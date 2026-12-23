import { fireEvent, render, screen } from "@testing-library/react";
import { EbayConnectionControls } from "./EbayConnectionControls";
import { beginExistingOfferAuthorization } from "../../app/settings/integrations/ebay/actions";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("../../app/settings/integrations/ebay/actions", () => ({
  beginExistingOfferAuthorization: vi.fn(async () => ({ ok: false, error: "Connection changed" })),
}));

it("only offers the separate permission request after server approval and explicit confirmation", async () => {
  const { rerender } = render(<EbayConnectionControls connected />);
  const button = () => screen.queryByRole("button", { name: /Authorize existing inventory/ });
  expect(button()).toBeNull();
  rerender(<EbayConnectionControls connected offerApprovalAvailable />);
  expect(button()).toBeDisabled();
  expect(beginExistingOfferAuthorization).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox", { name: /replace this seller/ }));
  fireEvent.click(button()!);
  expect(await screen.findByText("Connection changed")).toBeVisible();
  expect(beginExistingOfferAuthorization).toHaveBeenCalledExactlyOnceWith(true);
});

it("does not present an automatic renewal or generic reauthorization for this grant", () => {
  render(<EbayConnectionControls connected offerAuthorized />);
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Disconnect eBay" })).toBeVisible();
});
