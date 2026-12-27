// Server-held credentials alone must never opt a production deployment into spending.
// A personal provider is selected separately and lives only for the user's request.
export function serverProvidersAllowed() {
  const setting = process.env.STUDYPOD_SERVER_PROVIDERS;
  return process.env.NODE_ENV === "production" ? setting === "true" : setting !== "false";
}
