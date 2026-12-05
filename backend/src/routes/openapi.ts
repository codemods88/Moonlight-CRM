import { Hono } from "hono";
import { API_SCOPES } from "../lib/apiKeys";

const openapi = new Hono();

const idPath = { name: "id", in: "path", required: true, schema: { type: "string" } } as const;
const pageQuery = [
  { name: "page", in: "query", schema: { type: "integer", minimum: 1 } },
  { name: "pageSize", in: "query", schema: { type: "integer", minimum: 1, maximum: 100 } },
  { name: "q", in: "query", schema: { type: "string" }, description: "Free-text search." },
] as const;

function crudPaths(resource: string, scope: string, schema: string) {
  return {
    [`/${resource}`]: {
      get: {
        summary: `List ${resource}`,
        tags: [resource],
        "x-required-scope": `${scope}.read`,
        parameters: pageQuery,
        responses: { "200": { description: "A page of records." }, "401": { $ref: "#/components/responses/Unauthorized" } },
      },
      post: {
        summary: `Create ${resource}`,
        tags: [resource],
        "x-required-scope": `${scope}.write`,
        requestBody: { required: true, content: { "application/json": { schema: { $ref: `#/components/schemas/${schema}Input` } } } },
        responses: { "201": { description: "Created." }, "400": { $ref: "#/components/responses/BadRequest" } },
      },
    },
    [`/${resource}/{id}`]: {
      get: {
        summary: `Get ${resource}`,
        tags: [resource],
        "x-required-scope": `${scope}.read`,
        parameters: [idPath],
        responses: { "200": { description: "The record." }, "404": { $ref: "#/components/responses/NotFound" } },
      },
      patch: {
        summary: `Update ${resource}`,
        tags: [resource],
        "x-required-scope": `${scope}.write`,
        parameters: [idPath],
        requestBody: { required: true, content: { "application/json": { schema: { $ref: `#/components/schemas/${schema}Input` } } } },
        responses: { "200": { description: "Updated." }, "404": { $ref: "#/components/responses/NotFound" } },
      },
      delete: {
        summary: `Delete ${resource}`,
        tags: [resource],
        "x-required-scope": `${scope}.delete`,
        parameters: [idPath],
        responses: { "200": { description: "Deleted." }, "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
  };
}

openapi.get("/openapi.json", (c) =>
  c.json({
    openapi: "3.1.0",
    info: {
      title: "Moonlight CRM API",
      version: "1.0.0",
      description:
        "Workspace-scoped CRM API. Authenticate with a session cookie for the web app or a scoped API key for server-to-server integrations. Every API key is limited by both its scopes and the permissions of its owner.",
    },
    servers: [{ url: "/api" }],
    security: [{ bearerAuth: [] }, { cookieAuth: [] }],
    tags: [
      { name: "contacts" },
      { name: "companies" },
      { name: "deals" },
      { name: "quotes" },
      { name: "invoices" },
      { name: "tickets" },
      { name: "api-keys" },
      { name: "record-shares" },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "mk_live_...",
          description: `Scoped API key. Available scopes: ${API_SCOPES.join(", ")}.`,
        },
        cookieAuth: { type: "apiKey", in: "cookie", name: "better-auth.session_token" },
      },
      responses: {
        Unauthorized: { description: "Missing, expired or revoked credential." },
        BadRequest: { description: "The request was rejected.", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        NotFound: { description: "The resource was not found in this workspace." },
      },
      schemas: {
        Error: { type: "object", properties: { error: { type: "string" } }, required: ["error"] },
        ContactInput: {
          type: "object",
          properties: {
            firstName: { type: "string" },
            lastName: { type: "string" },
            email: { type: "string", format: "email" },
            phone: { type: "string" },
            ownerId: { type: "string" },
            companyId: { type: "string" },
            lifecycleStage: { type: "string" },
            leadStatus: { type: "string" },
          },
          required: ["firstName", "lastName", "email"],
        },
        CompanyInput: {
          type: "object",
          properties: {
            name: { type: "string" },
            domain: { type: "string" },
            industry: { type: "string" },
            city: { type: "string" },
            ownerId: { type: "string" },
          },
          required: ["name"],
        },
        DealInput: {
          type: "object",
          properties: {
            name: { type: "string" },
            amount: { type: "integer" },
            pipelineId: { type: "string" },
            stageId: { type: "string" },
            closeDate: { type: "string", format: "date-time" },
            ownerId: { type: "string" },
          },
          required: ["name", "amount", "pipelineId", "stageId", "closeDate"],
        },
        QuoteInput: {
          type: "object",
          properties: {
            dealId: { type: "string" },
            number: { type: "string" },
            currency: { type: "string", pattern: "^[A-Z]{3}$" },
            currencyDecimals: { type: "integer", minimum: 0, maximum: 3 },
            status: { type: "string" },
            notes: { type: "string" },
            validUntil: { type: "string", format: "date-time" },
            lines: { type: "array", items: { $ref: "#/components/schemas/CommercialLineInput" } },
          },
          required: ["number", "currency", "lines"],
        },
        InvoiceInput: {
          type: "object",
          properties: {
            dealId: { type: "string" },
            quoteId: { type: "string" },
            number: { type: "string" },
            currency: { type: "string", pattern: "^[A-Z]{3}$" },
            currencyDecimals: { type: "integer", minimum: 0, maximum: 3 },
            status: { type: "string" },
            notes: { type: "string" },
            issuedAt: { type: "string", format: "date-time" },
            dueAt: { type: "string", format: "date-time" },
            amountPaidMinor: { type: "integer", minimum: 0 },
            lines: { type: "array", items: { $ref: "#/components/schemas/CommercialLineInput" } },
          },
          required: ["number", "currency", "lines"],
        },
        CommercialLineInput: {
          type: "object",
          properties: {
            description: { type: "string" },
            quantityMilli: { type: "integer", description: "Negative quantities make credit lines." },
            unitPriceMinor: { type: "integer", description: "Negative prices make credit lines." },
            discountBasisPoints: { type: "integer", minimum: 0, maximum: 10000 },
            taxRateBasisPoints: { type: "integer", minimum: 0, maximum: 10000 },
            sortOrder: { type: "integer", minimum: 0 },
          },
          required: ["description", "quantityMilli", "unitPriceMinor"],
        },
        TicketInput: {
          type: "object",
          properties: {
            name: { type: "string" },
            description: { type: "string" },
            status: { type: "string" },
            priority: { type: "string" },
            ownerId: { type: "string" },
          },
          required: ["name", "status", "priority"],
        },
        RecordShareInput: {
          type: "object",
          properties: {
            userId: { type: "string" },
            teamId: { type: "string" },
            level: { type: "string", enum: ["read", "write"] },
          },
        },
      },
    },
    paths: {
      ...crudPaths("contacts", "records", "Contact"),
      ...crudPaths("companies", "records", "Company"),
      ...crudPaths("deals", "records", "Deal"),
      ...crudPaths("quotes", "records", "Quote"),
      ...crudPaths("invoices", "records", "Invoice"),
      ...crudPaths("tickets", "records", "Ticket"),
      "/api-keys": {
        get: {
          summary: "List API keys and service accounts",
          tags: ["api-keys"],
          "x-required-scope": "api_keys.manage",
          responses: { "200": { description: "Keys and service accounts." } },
        },
        post: {
          summary: "Create a scoped API key",
          tags: ["api-keys"],
          "x-required-scope": "api_keys.manage",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    name: { type: "string" },
                    scopes: { type: "array", items: { type: "string", enum: API_SCOPES } },
                    expiresInDays: { type: "integer", minimum: 1, maximum: 365 },
                    serviceAccountId: { type: "string" },
                  },
                  required: ["name", "scopes"],
                },
              },
            },
          },
          responses: { "201": { description: "The plaintext token is returned once." } },
        },
      },
      "/api-keys/{id}": {
        delete: {
          summary: "Revoke an API key",
          tags: ["api-keys"],
          "x-required-scope": "api_keys.manage",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Revoked." } },
        },
      },
      "/api-keys/{id}/rotate": {
        post: {
          summary: "Rotate an API key",
          description: "Revokes the old key and returns a replacement token once.",
          tags: ["api-keys"],
          "x-required-scope": "api_keys.manage",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "201": { description: "Replacement key and token." } },
        },
      },
      "/service-accounts": {
        post: {
          summary: "Create a service account",
          tags: ["api-keys"],
          "x-required-scope": "api_keys.manage",
          requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" }, description: { type: "string" } }, required: ["name"] } } },
          },
          responses: { "201": { description: "Created." } },
        },
      },
      "/service-accounts/{id}": {
        delete: {
          summary: "Delete a service account and its keys",
          tags: ["api-keys"],
          "x-required-scope": "api_keys.manage",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Deleted." } },
        },
      },
      "/records/{type}/{id}/shares": {
        get: {
          summary: "List record shares",
          tags: ["record-shares"],
          "x-required-scope": "records.read",
          parameters: [
            { name: "type", in: "path", required: true, schema: { type: "string", enum: ["contact", "company", "deal", "ticket"] } },
            idPath,
          ],
          responses: { "200": { description: "Shares for the record." } },
        },
        post: {
          summary: "Share a record with a user or team",
          tags: ["record-shares"],
          "x-required-scope": "records.share",
          parameters: [
            { name: "type", in: "path", required: true, schema: { type: "string", enum: ["contact", "company", "deal", "ticket"] } },
            idPath,
          ],
          requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/RecordShareInput" } } } },
          responses: { "201": { description: "Shared." } },
        },
      },
      "/records/{type}/{id}/shares/{shareId}": {
        delete: {
          summary: "Revoke a record share",
          tags: ["record-shares"],
          "x-required-scope": "records.share",
          parameters: [
            { name: "type", in: "path", required: true, schema: { type: "string" } },
            idPath,
            { name: "shareId", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "200": { description: "Revoked." } },
        },
      },
    },
  }),
);

export default openapi;
