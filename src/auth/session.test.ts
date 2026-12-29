const { session, redirect } = vi.hoisted(() => ({ session: vi.fn(), redirect: vi.fn(() => { throw new Error("redirect:/sign-in"); }) }));
vi.mock("server-only", () => ({}));
vi.mock("./server", () => ({ getAuth: () => ({ api: { getSession: session } }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect }));
import { requireUser } from "./session";

it("denies absent and migration-holder sessions; returns only identity from verified sessions", async () => {
  session.mockResolvedValue(null);
  await expect(requireUser()).rejects.toThrow("redirect:/sign-in");
  session.mockResolvedValue({ user: { id: "legacy-unclaimed", name: "Holder" } });
  await expect(requireUser()).rejects.toThrow("redirect:/sign-in");
  session.mockResolvedValue({ user: { id: "internal-user", name: "User", email: "private@example.test" } });
  expect(await requireUser()).toEqual({ id: "internal-user", name: "User" });
  session.mockRejectedValue(new Error("private database credentials"));
  await expect(requireUser()).rejects.toThrow("Authentication is temporarily unavailable.");
});

it("only returns a non-credential marker on request, bound to that session and account", async () => {
  const user = { id: "test-owner", name: "Seller" };
  session.mockResolvedValue({ user, session: { id: "session-one", userId: user.id } });
  const first = await requireUser({ photoContext: true });
  expect(first).toMatchObject({ ...user, photoContext: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(await requireUser({ photoContext: true })).toEqual(first);
  expect(await requireUser()).toEqual(user);
  session.mockResolvedValue({ user, session: { id: "session-two", userId: user.id } });
  expect(await requireUser({ photoContext: true })).not.toEqual(first);
  session.mockResolvedValue({ user, session: { id: "session-one", userId: "different" } });
  await expect(requireUser({ photoContext: true })).rejects.toThrow("redirect:/sign-in");
});
