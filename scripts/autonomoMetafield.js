require("dotenv").config();
const axios = require("axios");

const SHOP_NAME = process.env.SHOP_NAME;
const ACCESS_TOKEN = process.env.ACCESS_TOKEN;
const API_VERSION = "2023-07";

const NAMESPACE = "custom";
const KEY = "responsabilidad_autonomo";

const getResponsabilidadAutonomoMetafieldId = async (customerId) => {
  const endpoint = `https://${SHOP_NAME}/admin/api/${API_VERSION}/customers/${customerId}/metafields.json`;

  const response = await axios.get(endpoint, {
    headers: { "X-Shopify-Access-Token": ACCESS_TOKEN },
  });

  const metafields = response.data.metafields || [];
  const existing = metafields.find(
    (m) => m.namespace === NAMESPACE && m.key === KEY,
  );
  return existing ? existing.id : null;
};

const setResponsabilidadAutonomoMetafield = async (customerId, payload) => {
  const value = JSON.stringify(payload);

  const existingId = await getResponsabilidadAutonomoMetafieldId(customerId);

  if (existingId) {
    const endpoint = `https://${SHOP_NAME}/admin/api/${API_VERSION}/customers/${customerId}/metafields/${existingId}.json`;
    const response = await axios.put(
      endpoint,
      {
        metafield: {
          id: existingId,
          value,
          type: "json",
        },
      },
      { headers: { "X-Shopify-Access-Token": ACCESS_TOKEN } },
    );
    return response.data.metafield;
  }

  const endpoint = `https://${SHOP_NAME}/admin/api/${API_VERSION}/customers/${customerId}/metafields.json`;
  const response = await axios.post(
    endpoint,
    {
      metafield: {
        namespace: NAMESPACE,
        key: KEY,
        value,
        type: "json",
      },
    },
    { headers: { "X-Shopify-Access-Token": ACCESS_TOKEN } },
  );
  return response.data.metafield;
};

module.exports = {
  setResponsabilidadAutonomoMetafield,
  getResponsabilidadAutonomoMetafieldId,
};
