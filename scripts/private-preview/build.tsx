import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { manualSiteSchema } from "../../src/domain/marketplaceListing";
import { marketplaceMappers } from "../../src/platforms";
import { photoTargets } from "../../src/platforms/photoTargets";
import { listingFixture } from "../../src/test/fixtures";

const sites = ["offerup", "facebook-marketplace", "craigslist", "ebay", "reverb"] as const;
const sample = listingFixture({
  title: "Midnight chorus pedal",
  description: "Warm stereo chorus with rate and depth controls. Tested in both channels. Minor wear on the base. Includes the original box.",
  askingPrice: { amount: 85, currency: "USD" },
  category: "Effects and Pedals", condition: "good",
  attributes: { brand: "Midnight", model: "C-02", type: "Chorus", finish: "Indigo" },
  selectedPlatforms: [...sites],
});
const destinations = sites.map(site => ({
  ...photoTargets.find(target => target.key === site)!,
  manual: manualSiteSchema.safeParse(site).success,
  draft: marketplaceMappers[site].createDraft(sample),
  errors: marketplaceMappers[site].validate(sample).errors,
}));

function Pedal() {
  return <svg aria-hidden="true" width="94" height="114" viewBox="0 0 94 114">
    <g transform="translate(13 5) rotate(-7 34 52)">
      <rect x="-4" y="25" width="76" height="12" rx="2" fill="#8395b8"/>
      <rect y="3" width="68" height="101" rx="9" fill="#121f4b"/>
      <rect width="68" height="99" rx="9" fill="#364aa0"/>
      {[19,49].map(x => <g key={x}><circle cx={x} cy="18" r="10" fill="#141f41"/>
        <path d={`M${x} 18 l4 -7`} stroke="white" strokeWidth="2"/></g>)}
      <path d="M7 46Q20 31 34 46T61 46M7 51Q20 36 34 51T61 51" stroke="#95e8ce" fill="none" strokeWidth="2"/>
      <circle cx="34" cy="67" r="3" fill="#ffb789"/>
      <circle cx="34" cy="83" r="9" fill="white" stroke="#c0c7de" strokeWidth="4"/>
    </g>
  </svg>;
}

// Serialize only visible text from the fixed fixture, never a listing or an application bundle.
function Preview() {
  return <>
    <header><strong>Marketplace Posting Assistant</strong><button id="reset">Reset demo</button></header>
    <main>
      <p className="label">Interactive sample · One listing, five destinations</p>
      <section className="product" aria-label="Sample listing">
        <Pedal/>
        <div><h1>{sample.title}</h1><p>${sample.askingPrice.amount} · Good condition · <strong id="state">Draft</strong></p></div>
        <button id="sell">Mark sold locally</button>
      </section>
      <div className="columns">
        <section aria-labelledby="preview">
          <h2 id="preview">Review the listing</h2>
          <label htmlFor="site">Marketplace</label>
          <select id="site" autoComplete="off">
            {destinations.map(site => <option key={site.key} value={site.key}>{site.label}</option>)}
          </select>
          {destinations.map(({ key, label, limit, draft, errors }, i) =>
            <article key={key} hidden={i !== 0} data-site={key} aria-label={label}>
              <dl>{draft.fields.filter(field => ["title", "price", "description"].includes(field.key)).map(field =>
                <div key={field.key}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}
                <div><dt>Photo folder limit</dt><dd>{limit} photos</dd></div>
              </dl>
              {errors.length > 0 && <ul>{errors.map(error => <li key={error}>{error}</li>)}</ul>}
            </article>)}
        </section>
        <section aria-labelledby="posts">
          <h2 id="posts">Track manual posts</h2>
          <p>Imagine you posted on OfferUp. Record it here, then mark the pedal sold to see what needs attention.</p>
          {destinations.filter(site => site.manual).map(site =>
            <div className="row" key={site.key}><strong>{site.label}</strong>
              <button data-note={site.label} aria-label={`Mark as posted · ${site.label}`}>Mark as posted</button></div>)}
          <p role="status" id="summary"></p>
        </section>
      </div>
      <footer>Sample data only. Nothing is posted, removed or saved. Reload to start over.</footer>
    </main>
  </>;
}

function asset(name: string) {
  return readFileSync(join(import.meta.dirname, name), "utf8").replace(/\r\n/g, "\n");
}
function digest(text: string, encoding: "hex" | "base64") {
  return createHash("sha256").update(text).digest(encoding);
}

export function buildPreview() {
  const css = asset("preview.css");
  const js = asset("controls.js");
  const policy = `default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; img-src data:; style-src 'sha256-${digest(css, "base64")}'; script-src 'sha256-${digest(js, "base64")}'`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex,nofollow">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>One listing, five destinations · Sample workspace</title>
<link rel="icon" href="data:,"><style>${css}</style></head>
<body>${renderToStaticMarkup(<Preview/>)}<script>${js}</script></body></html>\n`;
  const headers = `/*
  Cache-Control: private, no-store
  Content-Security-Policy: ${policy}; frame-ancestors 'none'
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  X-Robots-Tag: noindex, nofollow
`;
  return { "index.html": html, "_headers": headers };
}

// No deployment step. Fresh output keeps stale files and local configuration out.
export function writePreview(root: string) {
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, "sample-"));
  for (const [name, text] of Object.entries(buildPreview())) {
    writeFileSync(join(directory, name), text, { flag: "wx" });
    console.log(digest(text, "hex"), join(directory, name));
  }
  return directory;
}
