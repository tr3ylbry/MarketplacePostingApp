import { launch } from "./offer-probe/launch";

try {
  await launch(process.argv.slice(2));
} catch {
  console.error("Disposable offer operator unavailable. Do not retry.");
  process.exitCode = 1;
}
