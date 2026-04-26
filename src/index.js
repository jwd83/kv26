#!/usr/bin/env node
import { createBot } from "./bot.js";
import { loadSettings } from "./config.js";

const settings = loadSettings();
const bot = createBot(settings);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    console.log(`Received ${signal}; shutting down`);
    await bot.stop();
    process.exit(0);
  });
}

await bot.start();
