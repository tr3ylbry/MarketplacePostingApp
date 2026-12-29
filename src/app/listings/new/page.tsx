import { ListingEditor } from "../../../features/listings/components/ListingEditor";
import { requireUser } from "../../../auth/session";
import { captureSettings } from "../../../infrastructure/capture/settings";

export default async function NewListingPage() {
  await requireUser();
  return <ListingEditor initialListing={null} phoneEnabled={!!captureSettings(process.env)} />;
}
