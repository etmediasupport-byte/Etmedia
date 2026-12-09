// Builds ../frontend when the deploy has it. Some hosts stage only this backend folder:
// then the frontend build already committed in public/ is served as is.
import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, "../frontend");

if (fs.existsSync(path.join(frontendDir, "package.json"))) {
  console.log(`[Build] Building frontend in ${frontendDir}`);
  execSync("npm install --include=dev && npm run build", { cwd: frontendDir, stdio: "inherit" });
} else {
  console.log("[Build] ../frontend not in this deploy: using the frontend build committed in public/");
}
