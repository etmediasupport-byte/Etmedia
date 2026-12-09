import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const frontendDist = path.resolve(__dirname, "../frontend/dist");
const backendPublic = path.resolve(__dirname, "public");

console.log(`[Build Sync] Syncing frontend dist from: ${frontendDist} to ${backendPublic}`);

if (fs.existsSync(frontendDist)) {
  const uploadsBackup = path.join(backendPublic, "uploads");
  const tempUploads = path.resolve(__dirname, "temp_uploads_backup");

  let hasUploads = false;
  if (fs.existsSync(uploadsBackup)) {
    try {
      fs.cpSync(uploadsBackup, tempUploads, { recursive: true, force: true });
      hasUploads = true;
    } catch (e) {}
  }

  if (fs.existsSync(backendPublic)) {
    fs.rmSync(backendPublic, { recursive: true, force: true });
  }
  fs.mkdirSync(backendPublic, { recursive: true });

  // Copy recursive
  fs.cpSync(frontendDist, backendPublic, { recursive: true, force: true });

  if (hasUploads && fs.existsSync(tempUploads)) {
    const targetUploads = path.join(backendPublic, "uploads");
    fs.mkdirSync(targetUploads, { recursive: true });
    fs.cpSync(tempUploads, targetUploads, { recursive: true, force: true });
    fs.rmSync(tempUploads, { recursive: true, force: true });
  }

  console.log("✅ [Build Sync] Successfully updated backend/public with latest frontend production build!");
} else {
  console.log("[Build Sync] ../frontend/dist not found: keeping the frontend build committed in public/");
}

// Fonts for server-side poster rendering: needed with or without a frontend build
const fontsSource = path.resolve(__dirname, "fonts");
const fontsDist = path.resolve(__dirname, "dist/fonts");
if (fs.existsSync(fontsSource)) {
  fs.mkdirSync(fontsDist, { recursive: true });
  fs.cpSync(fontsSource, fontsDist, { recursive: true, force: true });
  console.log("✅ [Build Sync] Synced fonts to backend/dist/fonts");
}
