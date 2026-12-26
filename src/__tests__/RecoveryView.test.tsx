import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RecoveryView } from "../components/auth/RecoveryView";

const mocks = vi.hoisted(() => ({
  available: vi.fn(), recoverAccount: vi.fn(), resetPassphrase: vi.fn(), toast: vi.fn(),
}));
vi.mock("@/services/apiService", () => ({
  ApiService: { supportsAccountRecovery: mocks.available },
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => mocks }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => mocks }));
beforeEach(() => vi.resetAllMocks());

it("does not ask for a key when the deployed server is older or unavailable", async () => {
  mocks.available.mockRejectedValueOnce(new Error("offline"));
  const onBack = vi.fn();
  render(<RecoveryView onBack={onBack} onSuccess={vi.fn()} />);
  expect(await screen.findByText(/reset is unavailable/)).toBeInTheDocument();
  expect(screen.queryByLabelText(/recovery key/i)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to sign in" }));
  expect(onBack).toHaveBeenCalledOnce();
  expect(mocks.recoverAccount).not.toHaveBeenCalled();
});

it("masks the saved key, rejects mismatched entries and returns to sign-in after reset", async () => {
  mocks.available.mockResolvedValue(true);
  mocks.recoverAccount.mockResolvedValue({ resetToken: "temporary" });
  mocks.resetPassphrase.mockResolvedValue({ success: true, requiresSignIn: true });
  const success = vi.fn();
  render(<RecoveryView onBack={vi.fn()} onSuccess={success} />);
  const key = await screen.findByLabelText(/recovery key/i);
  expect(key).toHaveAttribute("type", "password");
  const fill = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });
  fill(screen.getByLabelText("Display name"), "Test");
  fill(key, "a".repeat(64));
  fireEvent.click(screen.getByRole("button", { name: "Verify key" }));
  fill(await screen.findByLabelText("New passphrase"), "example-one");
  expect(key).not.toBeInTheDocument();
  const confirm = screen.getByLabelText("Confirm new passphrase");
  fill(confirm, "example-two");
  const submit = screen.getByRole("button", { name: "Update passphrase" });
  fireEvent.click(submit);
  expect(mocks.resetPassphrase).not.toHaveBeenCalled();
  fill(confirm, "example-one");
  fireEvent.click(submit);
  await waitFor(() => expect(success).toHaveBeenCalledOnce());
  expect(mocks.resetPassphrase).toHaveBeenCalledWith("temporary", "example-one");
  expect(mocks.toast).toHaveBeenLastCalledWith(expect.objectContaining({
    description: "Sign in with your new passphrase to continue.",
  }));
});
