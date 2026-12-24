import { act, fireEvent, render, screen } from "@testing-library/react";
import { SingleSellerReview } from "./SingleSellerReview";

const card = { title: "Practice metronome", sku: "test-sku", ticket: "opaque", expiresAt: "2030-05-05T10:00:00Z" };
async function click(name: RegExp) {
  const button = await screen.findByRole("button", { name });
  await act(async () => { fireEvent.click(button); });
}

it("requires selection and an explicit exclusive-use acknowledgement before one create action", async () => {
  const run = vi.fn().mockResolvedValueOnce({ ...card, action: "select" })
    .mockResolvedValueOnce({ ...card, ticket: "fresh", action: "create", confirmation: "I have exclusive use." })
    .mockResolvedValueOnce({ action: "done", outcome: "reference-saved" });
  render(<SingleSellerReview runAction={run} />);
  expect(run).not.toHaveBeenCalled();
  await click(/Check for/);
  await click(/Select this existing item/);
  const button = await screen.findByRole("button", { name: /Simulate creating/ });
  expect(button).toBeDisabled();
  expect(screen.getByText(/SKU test-sku/)).toBeVisible();
  fireEvent.click(screen.getByRole("checkbox", { name: /exclusive/ }));
  await click(/Simulate creating/);
  expect(await screen.findByText(/reference saved/)).toBeVisible();
  expect(run.mock.calls).toEqual([[{ action: "inspect" }], [{ action: "select", ticket: "opaque" }],
    [{ action: "create", ticket: "fresh", exclusive: true }]]);
  expect(screen.queryByRole("button")).toBeNull();
});

it("shows only verification or cancellation for a saved reference and stops after an uncertain response", async () => {
  const run = vi.fn().mockResolvedValueOnce({ ...card, action: "verify" }).mockRejectedValueOnce(Error("private"));
  render(<SingleSellerReview runAction={run} />);
  await click(/Check for/);
  await click(/Verify only/);
  expect(await screen.findByText(/Do not create another/)).toBeVisible();
  expect(screen.queryByText(/private/)).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

it.each([1, 2])("requires a deliberate choice from %i suggestion(s) before separate confirmation", async count => {
  const options = [{ id: "one", sku: "MTR-1" }, { id: "two", sku: "MTR-2" }].slice(0, count);
  const chosen = options[count - 1];
  const run = vi.fn().mockResolvedValueOnce({ ...card, action: "choose", options })
    .mockResolvedValueOnce({ ...card, action: "create", sku: chosen.sku, ticket: "confirm", confirmation: "Exclusive use" });
  render(<SingleSellerReview runAction={run} />);
  await click(/Check for/);
  const choices = await screen.findAllByRole("radio");
  expect(choices).toHaveLength(count);
  for (const choice of choices) expect(choice).not.toBeChecked();
  expect(screen.getByRole("button", { name: /Review selected/ })).toBeDisabled();
  fireEvent.click(screen.getByRole("radio", { name: "SKU " + chosen.sku }));
  await click(/Review selected/);
  expect(run.mock.calls[1]).toEqual([{ action: "choose", ticket: card.ticket, option: chosen.id }]);
  expect(screen.getByRole("button", { name: /Simulate creating/ })).toBeDisabled();
  expect(screen.getByRole("checkbox")).not.toBeChecked();
});

it("requires both checks for the chosen SKU and never sends the SKU back as authority", async () => {
  const run = vi.fn().mockResolvedValueOnce({ ...card, action: "choose", options: [{ id: "option", sku: card.sku }] })
    .mockResolvedValueOnce({ ...card, ticket: "item-ticket", action: "create",
      itemCheck: "I checked test-sku for conflicts.", confirmation: "I have exclusive use and accept the risk." })
    .mockResolvedValueOnce({ action: "done", outcome: "reference-saved" });
  render(<SingleSellerReview runAction={run} />);
  await click(/Check for/);
  fireEvent.click(await screen.findByRole("radio"));
  await click(/Review selected/);
  const create = await screen.findByRole("button", { name: /Simulate creating/ });
  const exclusive = screen.getByRole("checkbox", { name: /exclusive/ });
  const item = screen.getByRole("checkbox", { name: /checked test-sku/ });
  expect(create).toBeDisabled();
  fireEvent.click(exclusive);
  expect(create).toBeDisabled();
  fireEvent.click(exclusive);
  fireEvent.click(item);
  expect(create).toBeDisabled();
  fireEvent.click(exclusive);
  await click(/Simulate creating/);
  expect(run).toHaveBeenLastCalledWith({ action: "attest", ticket: "item-ticket", exclusive: true, checkedItem: true });
  expect(await screen.findByText(/reference saved/)).toBeVisible();
});
