require("dotenv").config();
const axios = require("axios");

const SHOP_NAME = process.env.SHOP_NAME;
const ACCESS_TOKEN = process.env.ACCESS_TOKEN;
const API_VERSION = "2023-07";

// Crea un cliente B2B en Shopify vía Admin API, con tags, nota y
// metafields configurados en una sola llamada atómica. Así no hace
// falta esperar al webhook customers/create ni hacer escrituras
// posteriores.
const createB2BCustomer = async ({
  email,
  password,
  firstName,
  lastName,
  tags,
  note,
  metafields,
  acceptsMarketing,
}) => {
  const endpoint = `https://${SHOP_NAME}/admin/api/${API_VERSION}/customers.json`;

  const customer = {
    email,
    password,
    password_confirmation: password,
    first_name: firstName || "",
    last_name: lastName || "",
    verified_email: true,
    tags: Array.isArray(tags) ? tags.join(", ") : tags || "",
    note: note || "",
    accepts_marketing: !!acceptsMarketing,
    send_email_welcome: false,
  };

  if (Array.isArray(metafields) && metafields.length > 0) {
    customer.metafields = metafields;
  }

  const response = await axios.post(
    endpoint,
    { customer },
    { headers: { "X-Shopify-Access-Token": ACCESS_TOKEN } },
  );

  return response.data.customer;
};

module.exports = { createB2BCustomer };
