/** Express + EJS entry point for Local Crypto Market Intelligence (Port 3000, 0.0.0.0). */

import path from "node:path";
import express from "express";
import { loadSettings } from "./src/config.ts";
import { IntelligenceService } from "./src/reporting/service.ts";
import { createRouter } from "./src/web/routes.ts";

const settings = loadSettings();
const service = new IntelligenceService(settings);

const app = express();
app.set("view engine", "ejs");
app.set("views", path.join(process.cwd(), "views"));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use("/static", express.static(path.join(process.cwd(), "public", "static")));

app.use(createRouter(service));

const PORT = 3000;
const HOST = "0.0.0.0";

app.listen(PORT, HOST, () => {
  console.log(`Local Crypto Market Intelligence running at http://${HOST}:${PORT}`);
});
