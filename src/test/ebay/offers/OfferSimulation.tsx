import "server-only";
import { SingleSellerReview } from "../../../features/ebay/SingleSellerReview";
import { selectionReview } from "./selection";
import { revalidatePath } from "next/cache";
import { requireEbaySession } from "../../../auth/ebaySession";
import { getDatabase } from "../../../infrastructure/db/client";
import { simulationDatabaseUrl } from "./database";
import { simulateOffers } from "./workflow";
import { InspectOffer } from "./InspectOffer";
import { SimulationSubmit } from "./SimulationSubmit";

async function workflow(listingId: string, version: string) {
  const name = new URL(simulationDatabaseUrl()).pathname.slice(1);
  return simulateOffers(getDatabase(), name, await requireEbaySession(), listingId, version);
}

export async function OfferSimulation({ listingId, version }: { listingId: string; version: string }) {
  const review = await (await workflow(listingId, version)).review();

  if (!review) {
    if (!await selectionReview(listingId)) return null;
    async function simulate(command: unknown) {
      "use server";
      const run = await selectionReview(listingId);
      if (!run) throw new Error("Selection simulation unavailable.");
      return run(listingId, command);
    }
    return <SingleSellerReview runAction={simulate} />;
  }

  async function inspect() {
    "use server";
    if (!review) return null;
    return (await workflow(listingId, version)).inspect(review);
  }

  async function submit(data: FormData) {
    "use server";
    const action = data.get("operation");
    if (!review || (action !== "create" && action !== "lose-readback" && action !== "lose-create" &&
        action !== "recover" && action !== "cleanup")) return;
    const sim = await workflow(listingId, version);
    await sim.run(review, action);
    revalidatePath(`/listings/${listingId}/ebay`);
  }

  return <section className="panel" aria-labelledby="simulation-heading">
    <h2 id="simulation-heading">Unpublished offer simulation</h2>
    <p>Local test data only. No eBay requests or live listings.</p>
    <form action={submit}>
      {review?.step === "ready" ? <>
        <label>Test scenario
          <select name="operation">
            <option value="create">Normal creation</option>
            <option value="lose-readback">Interrupt verification after saving the offer ID</option>
            <option value="lose-create">Lose the creation response before saving the ID</option>
          </select>
        </label>
        <SimulationSubmit label="Create simulated offer" />
      </> : review?.step === "created" ? <>
        <p role="status">Verification interrupted. Check the saved offer ID without creating another offer.</p>
        <input type="hidden" name="operation" value="recover" />
        <SimulationSubmit label="Verify saved offer" />
      </> : review?.step === "confirmed" ? <>
        <p role="status">Simulated offer verified as unpublished. Removal rechecks both test records and keeps your local draft.</p>
        <input type="hidden" name="operation" value="cleanup" />
        <SimulationSubmit label="Remove simulated offer and item" />
      </> : review?.step === "removed" ?
        <p role="status">Simulated offer and item removed. History retained.</p> :
        <p role="status">Outcome uncertain. Review the test records. Creation and removal are blocked.</p>}
    </form>
    {review && (review.step === "review" || review.step.endsWith("-intent")) &&
      <InspectOffer key={review.step} inspect={inspect} />}
  </section>;
}
