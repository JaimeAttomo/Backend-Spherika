const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const axios = require("axios"); // 👈 AÑADIDO
const xml2js = require("xml2js");
const { Parser, processors } = xml2js;
const {
  getCustomers,
  getCustomerById,
  getCustomerMetafields,
} = require("./scripts/getCustomers");
const {
  updateCustomerMetafieldBoolean,
  createBirthdayMetafieldForCustomer,
} = require("./scripts/updateCustomer");
const {
  setResponsabilidadAutonomoMetafield,
  getResponsabilidadAutonomoMetafieldId,
} = require("./scripts/autonomoMetafield");
const { createB2BCustomer } = require("./scripts/createB2BCustomer");

// Importa la lógica para actualizar la etiqueta B2B
const { updateCustomerTag } = require("./scripts/updateB2BTag");
const { sendMail } = require("./scripts/sendMail");

const app = express();
const PORT = process.env.PORT || 3000;
app.set("trust proxy", true); // Necesario en Railway/Proxies para obtener req.ip real

// --- MIDDLEWARE ---
app.use(
  cors({
    origin: "https://caviarspherika.com", // Reemplaza esto con tu dominio confiable
  }),
);

// El webhook de Shopify necesita el body RAW para verificar la firma HMAC.
// Por eso lo montamos antes de express.json() y guardamos el buffer crudo.
app.use(
  "/webhooks/shopify",
  express.raw({ type: "application/json", limit: "2mb" }),
);

app.use(express.json()); // Para parsear application/json
app.use(express.urlencoded({ extended: true })); // Para parsear application/x-www-form-urlencoded
app.use((req, res, next) => {
  console.log(`Petición recibida: ${req.method} ${req.url}`);
  next();
});
// ------------------

// --- STORE TEMPORAL DE ACEPTACIONES "AUTÓNOMO" ---
// Guardamos por email la IP y la fecha en la que el usuario aceptó la
// responsabilidad de autónomo en el formulario de registro. El webhook
// customers/create de Shopify lo consume cuando se crea el cliente.
const AUTONOMO_PENDING_TTL_MS = 30 * 60 * 1000; // 30 minutos
const autonomoPendingByEmail = new Map();

const setAutonomoPending = (email, data) => {
  if (!email) return;
  autonomoPendingByEmail.set(email.toLowerCase(), {
    ...data,
    storedAt: Date.now(),
  });
};

const takeAutonomoPending = (email) => {
  if (!email) return null;
  const key = email.toLowerCase();
  const entry = autonomoPendingByEmail.get(key);
  if (!entry) return null;
  autonomoPendingByEmail.delete(key);
  if (Date.now() - entry.storedAt > AUTONOMO_PENDING_TTL_MS) return null;
  return entry;
};

// Limpieza periódica para evitar fugas de memoria
setInterval(
  () => {
    const now = Date.now();
    for (const [email, entry] of autonomoPendingByEmail.entries()) {
      if (now - entry.storedAt > AUTONOMO_PENDING_TTL_MS) {
        autonomoPendingByEmail.delete(email);
      }
    }
  },
  5 * 60 * 1000,
);
// ------------------

// --- RUTAS DE CLIENTES Y METAFIELES ---
app.get("/customers", async (req, res) => {
  try {
    const customers = await getCustomers();
    res.json(customers);
  } catch (error) {
    console.error("Error retrieving customers:", error);
    res.status(500).send("Error retrieving customers.");
  }
});

app.get("/customer/:id", async (req, res) => {
  try {
    const customerId = req.params.id;
    const customer = await getCustomerById(customerId);
    if (customer) {
      res.json(customer);
    } else {
      res.status(404).json({ error: "Customer not found" });
    }
  } catch (error) {
    console.error("Error getting customer by ID:", error);
    res.status(500).send("Error processing request.");
  }
});

app.get("/customer-metafields/:customerId", async (req, res) => {
  try {
    const customerId = req.params.customerId;
    const metafields = await getCustomerMetafields(customerId);
    if (metafields) {
      res.json(metafields);
    } else {
      res
        .status(404)
        .json({ error: "Metafields not found for the given customer ID." });
    }
  } catch (error) {
    console.error("Error getting customer metafields:", error);
    res.status(500).json({ error: error.message });
  }
});

app.post("/update-metafield", async (req, res) => {
  try {
    const { customerId, metafields } = req.body;

    console.log("Received metafields[recetas]:", req.body.metafields?.recetas);

    if (!customerId || !metafields) {
      return res
        .status(400)
        .send("Missing customerId or metafields in request.");
    }

    let errors = [];
    for (const [key, value] of Object.entries(metafields)) {
      try {
        const result = await updateCustomerMetafieldBoolean(
          customerId,
          key,
          value === "true",
        );
        if (!result) {
          errors.push(`Error updating metafield with key: ${key}.`);
        }
      } catch (error) {
        errors.push(
          `Error processing request for metafield with key: ${key}. Error: ${error.message}`,
        );
      }
    }

    if (errors.length > 0) {
      res.status(500).send({ errors });
    } else {
      res.redirect("https://caviarspherika.com/account");
    }
  } catch (error) {
    console.error("Error updating metafield:", error);
    res.status(500).send("Error processing request.");
  }
});

app.post("/customer-birthday", async (req, res) => {
  const customerData = req.body; // Datos del cliente enviados por Shopify
  const notes = customerData.note || ""; // Acceder a la nota del cliente
  let birthday;

  // Extraer la fecha de cumpleaños de las notas si existe
  const birthdayNote = notes.match(/cumpleaños: ([0-9-]+)/); // Ajusta la regex según tu formato
  if (birthdayNote) {
    birthday = birthdayNote[1]; // Obtener la fecha de cumpleaños de la nota
  }

  try {
    const metafield = await createBirthdayMetafieldForCustomer(
      customerData.id,
      birthday,
    );
    res.status(200).json(metafield);
  } catch (error) {
    console.error("Error creating birthday metafield:", error);
    res.status(500).send("Error processing request.");
  }
});

// Nueva ruta para actualizar la etiqueta B2B
app.post("/update-b2b-tag", async (req, res) => {
  try {
    const { customerId } = req.body;

    if (!customerId) {
      return res.status(400).send("Falta el customerId.");
    }

    // Usamos la función para actualizar la etiqueta B2B del cliente
    const result = await updateCustomerTag(customerId, "B2B");

    if (result) {
      res.status(200).json({
        success: true,
        message: "Etiqueta B2B actualizada correctamente.",
      });
    } else {
      res.status(500).json({
        success: false,
        message: "Error al actualizar la etiqueta B2B.",
      });
    }
  } catch (error) {
    console.error("Error al actualizar la etiqueta B2B:", error.message);
    res.status(500).send("Error procesando la solicitud.");
  }
});

// --- RUTA VAT / VIES ---
const VIES_URL =
  "https://ec.europa.eu/taxation_customs/vies/services/checkVatService";

app.post("/api/vat/validate", async (req, res) => {
  console.log("Body recibido:", req.body);
  try {
    const { vat, isAutonomo } = req.body;

    if (!vat || typeof vat !== "string") {
      return res
        .status(400)
        .json({ success: false, error: "VAT requerido en el body." });
    }

    // Si el registro es como autónomo, no se valida el CIF contra VIES.
    if (isAutonomo === true || isAutonomo === "true") {
      console.log(
        "[VIES] Registro como autónomo: se omite la validación VIES.",
      );
      return res.json({
        success: true,
        valid: true,
        skipped: true,
        reason: "Registro como autónomo: no se valida en VIES.",
      });
    }

    const raw = vat.trim().toUpperCase();
    const match = raw.match(/^([A-Z]{2})([0-9A-Z]+)$/);
    if (!match) {
      return res.json({
        success: true,
        valid: false,
        reason:
          "Formato incorrecto. Debe empezar por código de país, ej. ES, FR, DE.",
      });
    }

    const countryCode = match[1];
    const vatNumber = match[2];

    const xml = `
      <soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tns="urn:ec.europa.eu:taxud:vies:services:checkVat:types">
        <soap:Body>
          <tns:checkVat>
            <tns:countryCode>${countryCode}</tns:countryCode>
            <tns:vatNumber>${vatNumber}</tns:vatNumber>
          </tns:checkVat>
        </soap:Body>
      </soap:Envelope>
    `.trim();

    const { data } = await axios.post(VIES_URL, xml, {
      headers: {
        "Content-Type": "text/xml; charset=utf-8",
        // axios ya pone Content-Length solo, realmente no hace falta
      },
      timeout: 15000,
    });

    console.log("VIES XML Response (Raw):", data);

    // Parser que quita prefijos (soap:, ns2:, tns:, etc.)
    const parser = new Parser({
      explicitArray: true,
      tagNameProcessors: [processors.stripPrefix],
    });

    const result = await parser.parseStringPromise(data);
    console.log("XML2JS Parsed Object:", JSON.stringify(result, null, 2));

    // Ahora las claves serán: Envelope -> Body -> checkVatResponse
    const envelope = result.Envelope;
    if (!envelope || !envelope.Body) {
      throw new Error("Respuesta SOAP inesperada (sin Envelope/Body)");
    }

    const body = envelope.Body[0];

    // Manejo de posibles errores SOAP (Fault)
    if (body.Fault) {
      console.error("SOAP Fault:", JSON.stringify(body.Fault, null, 2));
      return res.status(500).json({
        success: false,
        error: "Error SOAP devuelto por VIES.",
      });
    }

    const responseBody = body.checkVatResponse?.[0];
    if (!responseBody) {
      throw new Error("checkVatResponse no encontrado en la respuesta.");
    }

    const valid = responseBody.valid?.[0] === "true";
    const name = (responseBody.name?.[0] || "").trim();
    const address = (responseBody.address?.[0] || "").trim();

    console.log(`Resultado final extraído: Valid=${valid}, Name=${name}`);

    return res.json({
      success: true,
      valid,
      name,
      address,
    });
  } catch (error) {
    console.error(
      "Error al procesar VAT (posible error de parseo o VIES):",
      error?.message || error,
    );
    return res.status(500).json({
      success: false,
      error: "Error al procesar la respuesta o fallo de conexión con VIES.",
    });
  }
});
app.post("/mail/sendMail", async (req, res) => {
  try {
    await sendMail(req, res);
  } catch (error) {
    console.error("Error al enviar correo:", error.message);
    res.status(500).json({
      success: false,
      error: "Error al enviar el correo.",
    });
  }
});

// --- REGISTRO B2B (autónomos y empresas) ATÓMICO ---
// El frontend manda aquí TODOS los datos del registro. Aquí se crea el
// cliente vía Admin API en una sola llamada, con tags ("B2B" siempre,
// "Autonomo" si aplica), nota, y metafield custom.responsabilidad_autonomo
// con la IP/fecha que vemos en el servidor. Sin webhooks, sin race conditions.
app.post("/api/register/b2b", async (req, res) => {
  try {
    const {
      email,
      password,
      firstName,
      lastName,
      company,
      cif,
      isAutonomo,
      acceptsMarketing,
      acceptedAt,
    } = req.body || {};

    console.log("[Register B2B] Body:", {
      email,
      firstName,
      lastName,
      company,
      cif,
      isAutonomo,
      acceptsMarketing,
      password: password ? "***" : null,
    });

    if (!email || typeof email !== "string") {
      return res
        .status(400)
        .json({ success: false, error: "email requerido." });
    }
    if (!password || typeof password !== "string" || password.length < 5) {
      return res
        .status(400)
        .json({ success: false, error: "password requerido (mín. 5 caracteres)." });
    }

    const ip =
      (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
      req.ip ||
      req.connection?.remoteAddress ||
      "";
    const userAgent = req.headers["user-agent"] || null;
    const serverAcceptedAt = new Date().toISOString();

    const tags = ["B2B"];
    if (isAutonomo) tags.push("Autonomo");

    const noteLines = [];
    if (company) noteLines.push(`Empresa: ${company}`);
    if (cif) noteLines.push(`CIF: ${cif}`);
    if (isAutonomo) noteLines.push("Autonomo: Autonomo");
    noteLines.push("Cliente: B2B");
    const note = noteLines.join("\n");

    const metafields = [];
    if (isAutonomo) {
      metafields.push({
        namespace: "custom",
        key: "responsabilidad_autonomo",
        value: JSON.stringify({
          aceptado: true,
          ip,
          fecha: serverAcceptedAt,
          cliente_acepto_en:
            typeof acceptedAt === "string" ? acceptedAt : null,
          user_agent: userAgent,
          origen: "backend_register",
        }),
        type: "json",
      });
    }

    const customer = await createB2BCustomer({
      email,
      password,
      firstName,
      lastName,
      tags,
      note,
      metafields,
      acceptsMarketing,
    });

    console.log(
      `[Register B2B] Cliente creado id=${customer.id} email=${customer.email} tags=${tags.join(",")} autonomo=${!!isAutonomo}`,
    );

    return res.json({
      success: true,
      customer: { id: customer.id, email: customer.email },
    });
  } catch (error) {
    const shopifyErrors = error?.response?.data?.errors;
    console.error(
      "[Register B2B] Error:",
      shopifyErrors || error?.message || error,
    );

    let message = "Error creando el cliente.";
    if (shopifyErrors) {
      if (typeof shopifyErrors === "string") {
        message = shopifyErrors;
      } else if (shopifyErrors.email) {
        message = `Email: ${shopifyErrors.email.join(", ")}`;
      } else if (shopifyErrors.password) {
        message = `Password: ${shopifyErrors.password.join(", ")}`;
      } else {
        message = JSON.stringify(shopifyErrors);
      }
    }

    return res.status(400).json({ success: false, error: message });
  }
});

// --- TRACKING ACEPTACIÓN AUTÓNOMO (legacy, queda como fallback) ---
// El frontend llama a este endpoint justo antes de enviar el formulario de
// registro a Shopify cuando el checkbox "Autonomo" está marcado. Guardamos
// la IP del request y la fecha/hora del servidor, indexadas por email.
app.post("/api/register/autonomo-pending", (req, res) => {
  try {
    const { email, acceptedAt } = req.body || {};

    if (!email || typeof email !== "string") {
      return res
        .status(400)
        .json({ success: false, error: "email requerido en el body." });
    }

    const ip =
      (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
      req.ip ||
      req.connection?.remoteAddress ||
      "";

    const serverAcceptedAt = new Date().toISOString();

    setAutonomoPending(email, {
      ip,
      acceptedAt: serverAcceptedAt,
      clientAcceptedAt:
        typeof acceptedAt === "string" ? acceptedAt : null,
      userAgent: req.headers["user-agent"] || null,
    });

    console.log(
      `[Autonomo] Aceptación registrada para ${email} desde IP ${ip}`,
    );

    return res.json({ success: true });
  } catch (error) {
    console.error("[Autonomo] Error guardando pending:", error.message);
    return res
      .status(500)
      .json({ success: false, error: "Error guardando aceptación." });
  }
});

// --- WEBHOOK SHOPIFY customers/create ---
// Shopify llama a este endpoint cuando se crea un cliente. Si en la nota
// del cliente aparece "Autonomo", buscamos la aceptación pendiente por
// email y escribimos el metafield custom.responsabilidad_autonomo (JSON).
const SHOPIFY_WEBHOOK_SECRET = process.env.SHOPIFY_WEBHOOK_SECRET;

const verifyShopifyHmac = (rawBody, hmacHeader) => {
  if (!SHOPIFY_WEBHOOK_SECRET || !hmacHeader || !rawBody) return false;
  const digest = crypto
    .createHmac("sha256", SHOPIFY_WEBHOOK_SECRET)
    .update(rawBody)
    .digest("base64");
  try {
    return crypto.timingSafeEqual(
      Buffer.from(digest, "utf8"),
      Buffer.from(hmacHeader, "utf8"),
    );
  } catch (_) {
    return false;
  }
};

app.post("/webhooks/shopify/customers-create", async (req, res) => {
  // req.body es un Buffer porque montamos express.raw en /webhooks/shopify
  const rawBody = req.body;
  const hmacHeader = req.headers["x-shopify-hmac-sha256"];

  if (!SHOPIFY_WEBHOOK_SECRET) {
    console.error(
      "[Webhook] SHOPIFY_WEBHOOK_SECRET no configurado. Rechazando webhook.",
    );
    return res.status(401).send("Webhook secret not configured.");
  }

  if (!verifyShopifyHmac(rawBody, hmacHeader)) {
    console.warn("[Webhook] HMAC inválido. Webhook rechazado.");
    return res.status(401).send("Invalid HMAC.");
  }

  // Respondemos 200 cuanto antes y procesamos en background. Shopify
  // reintentará si tardamos demasiado o respondemos error.
  res.status(200).send("ok");

  try {
    const customer = JSON.parse(rawBody.toString("utf8"));
    const customerId = customer.id;
    const email = customer.email;
    const note = customer.note || "";

    console.log(
      `[Webhook] customers/create id=${customerId} email=${email}`,
    );

    if (!/autonomo/i.test(note)) {
      console.log(
        `[Webhook] Cliente ${customerId} no es autónomo. No se escribe metafield.`,
      );
      return;
    }

    // Si el cliente se creó vía /api/register/b2b el metafield ya existe.
    // No lo sobreescribimos para no perder la IP/fecha buenas.
    const existingMetafieldId =
      await getResponsabilidadAutonomoMetafieldId(customerId);
    if (existingMetafieldId) {
      console.log(
        `[Webhook] Cliente ${customerId} ya tiene metafield (id=${existingMetafieldId}). Omitido.`,
      );
      return;
    }

    const pending = takeAutonomoPending(email);

    const payload = {
      aceptado: true,
      ip: pending?.ip || null,
      fecha: pending?.acceptedAt || new Date().toISOString(),
      cliente_acepto_en: pending?.clientAcceptedAt || null,
      user_agent: pending?.userAgent || null,
      origen: pending ? "form_submit" : "webhook_fallback",
    };

    const metafield = await setResponsabilidadAutonomoMetafield(
      customerId,
      payload,
    );

    console.log(
      `[Webhook] Metafield custom.responsabilidad_autonomo escrito para ${customerId}:`,
      metafield?.id,
    );
  } catch (error) {
    console.error(
      "[Webhook] Error procesando customers/create:",
      error?.response?.data || error.message,
    );
  }
});

// -----------------------------

// --- INICIO DEL SERVIDOR ---
app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});
