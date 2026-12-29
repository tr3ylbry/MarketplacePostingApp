import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Short-lived fixture only. No system trust, keychain or project configuration.
export function captureCertificate(directory: string) {
  const key = join(directory, "key.pem"), cert = join(directory, "cert.pem");
  const config = join(directory, "openssl.cnf");
  writeFileSync(config, [
    "[req]", "distinguished_name = name", "x509_extensions = extensions",
    "[name]", "[extensions]", "subjectAltName = IP:127.0.0.1", "basicConstraints = critical,CA:FALSE", "",
  ].join("\n"), { flag: "wx" });
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key,
    "-out", cert, "-days", "1", "-subj", "/CN=127.0.0.1", "-config", config],
  { env: { NODE_ENV: "test", PATH: process.env.PATH, OPENSSL_CONF: config }, timeout: 15_000, stdio: "ignore" });
  chmodSync(key, 0o600);
  const ca = readFileSync(cert);
  const pin = createHash("sha256").update(new X509Certificate(ca).publicKey.export({ format: "der", type: "spki" })).digest("base64");
  return { pin, ca };
}
