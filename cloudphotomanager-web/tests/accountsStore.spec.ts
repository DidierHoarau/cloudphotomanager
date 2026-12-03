import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("axios", () => ({
  default: { get: mocks.get },
}));

import { AccountsStore } from "../stores/AccountsStore";

const twoAccounts = [
  { id: "a", name: "Alpha" },
  { id: "b", name: "Beta" },
];

describe("AccountsStore selection", () => {
  beforeEach(() => {
    mocks.get.mockReset();
    setActivePinia(createPinia());
  });

  it("keeps the chosen account across a background fetch", async () => {
    const store = AccountsStore();
    store.accounts = twoAccounts;
    store.accountSelected = "b";
    mocks.get.mockResolvedValue({ data: { accounts: twoAccounts } });

    await store.fetch();

    expect(store.accountSelected).toBe("b");
    expect(store.accounts.map((a) => a.id)).toEqual(["a", "b"]);
  });

  it("falls back to the first account when the selection is unknown", async () => {
    const store = AccountsStore();
    store.accountSelected = "gone";
    mocks.get.mockResolvedValue({ data: { accounts: twoAccounts } });

    await store.fetch();

    expect(store.accountSelected).toBe("a");
  });

  it("does not clear the list or selection on an empty response", async () => {
    const store = AccountsStore();
    store.accounts = [{ id: "x", name: "X" }];
    store.accountSelected = "x";
    mocks.get.mockResolvedValue({ data: { accounts: [] } });

    await store.fetch();

    expect(store.accounts).toEqual([{ id: "x", name: "X" }]);
    expect(store.accountSelected).toBe("x");
  });
});
