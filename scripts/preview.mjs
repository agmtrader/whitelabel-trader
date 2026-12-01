import { startWebServer } from "./web-server.mjs";

const port = Number(process.env.PREVIEW_PORT || 8082);
await startWebServer({ host: "127.0.0.1", port });
console.log(`AGM mobile preview: http://localhost:${port}/app/home`);
