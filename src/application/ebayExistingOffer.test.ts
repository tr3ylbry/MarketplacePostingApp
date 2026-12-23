// @vitest-environment node
import "../test/offlinePrototypeGuards";
import { checkExistingItem, checkNoOffers, createdReference, verifySavedOffer } from "./ebayExistingOffer";
import { planUnpublishedOffer } from "./ebayUnpublishedOffer";
import { listingFixture } from "../test/fixtures";

const planned = planUnpublishedOffer(listingFixture());
if (planned.issue !== null) throw Error();
const plan = planned;
const reply = (raw: string, status = 200) => ({ status, mime: "application/json", bytes: Buffer.from(raw) });

it("accepts only the exact existing item, explicit empty collection and recorded unpublished ID", () => {
  checkExistingItem(plan, reply(JSON.stringify({ sku: plan.item.sku, ...plan.item.fields })));
  checkNoOffers(reply('{"total":0,"offers":[]}'));
  const id = createdReference(reply('{"offerId":"253"}', 201));
  const body = reply(JSON.stringify({ ...plan.offer, offerId: id, status: "UNPUBLISHED" }));
  expect(verifySavedOffer(plan, id, body)).toBe(true);
  expect(verifySavedOffer(plan, "254", body)).toBe(false);
});

it.each(['{"total":0,"offers":[],"next":null}', '{"total":-0,"offers":[]}', '{"total":1e-400,"offers":[]}',
  '{"total":1,"total":0,"offers":[]}', '{"total":0,"offers":[],"errors":[]}', '{}', 'null'])(
  "rejects ambiguous offer coverage %#", raw => expect(() => checkNoOffers(reply(raw))).toThrow());

it.each(['{"offerId":123}', '{"offerId":"01"}', '{"offerId":"123","offerId":"123"}',
  '{"offerId":"123","warnings":[{}]}', '{"offerId":"123","listing":null}', '{"offerId":"123","errors":[]}',
  '{"offerId":"123","status":"UNPUBLISHED"}', '{"offerId":null}', '{"offerId":"123"}' + " ".repeat(65536)])(
  "refuses untrusted acknowledgements %#", raw => expect(() => createdReference(reply(raw, 201))).toThrow());

it("requires a complete JSON creation response and status 201", () => {
  const value = reply('{"offerId":"253"}');
  expect(() => createdReference(value)).toThrow();
  expect(() => createdReference({ ...value, status: 201, mime: "text/plain" })).toThrow();
  expect(() => createdReference({ ...value, status: 201, bytes: Buffer.from([255]) })).toThrow();
});
