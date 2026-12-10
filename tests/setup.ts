// Tests use their own database so they never touch development data.
// Never call the real Shippo from tests (shipping quotes fall back to the table).
delete process.env.SHIPPO_API_KEY;
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/yabe_test";
