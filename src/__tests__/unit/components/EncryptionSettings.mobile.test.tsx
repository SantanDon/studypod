import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EncryptionSettings } from "@/components/encryption/EncryptionSettings";

const auth = vi.hoisted(() => ({ isGuest: true, authMethod: "guest" }));
vi.mock("@/hooks/useAuthState", () => ({ useAuthState: () => auth }));
vi.mock("@/components/encryption/SecurityLogs", () => ({ SecurityLogs: () => null }));
vi.mock("@/components/encryption/MfaSettings", () => ({ MfaSettings: () => <button>Setup 2FA</button> }));
vi.mock("@/components/settings/DeveloperSettings", () => ({ DeveloperSettings: () => null }));
vi.mock("@/components/settings/ChatGPTSettings", () => ({ ChatGPTSettings: () => null }));
vi.mock("@/components/settings/LocalInferenceSettings", () => ({ LocalInferenceSettings: () => null }));
vi.mock("@/components/settings/CloudInferenceSettings", () => ({ CloudInferenceSettings: () => null }));
vi.mock("@/components/settings/PersonalProviderConnection", () => ({ PersonalProviderConnection: () => null }));

afterEach(() => {
  cleanup();
  Object.assign(auth, { isGuest: true, authMethod: "guest", user: null });
});

describe("settings tabs on small screens", () => {
  it("keeps the tab list and every panel in one main landmark with a section heading", async () => {
    const user = userEvent.setup();
    render(<EncryptionSettings />);
    const main = within(screen.getByRole("main"));
    expect(main.getByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();
    const tabs = within(main.getByRole("tablist", { name: "Settings" }));
    for (const [label, heading] of [
      ["Backup", "Notebook backups"],
      ["Security", "Account security"],
      ["Models", "Models and providers"],
      ["Developer", "Developer tools"],
    ]) {
      await user.click(tabs.getByRole("tab", { name: label }));
      const panel = within(main.getByRole("tabpanel", { name: label }));
      expect(panel.getByRole("heading", { level: 2, name: heading })).toBeTruthy();
    }
  });

  it("keeps every tab visibly labeled and named while using a compact mobile grid", () => {
    render(<EncryptionSettings />);

    const tabs = ["Backup", "Security", "Models", "Developer"];
    expect(screen.getAllByRole("tab")).toHaveLength(tabs.length);
    expect(screen.getByRole("link", { name: "Back to notebooks" }).getAttribute("href")).toBe("/");
    const list = screen.getByRole("tablist");
    expect(list.className).toContain("grid-cols-2");
    expect(list.className).toContain("h-auto");

    for (const label of tabs) {
      const tab = screen.getByRole("tab", { name: label });
      expect(tab.querySelector("span")?.textContent).toBe(label);
      expect(tab.querySelector("span")?.className).not.toContain("hidden");
    }
  });

  it("keeps account setup out of guest and device-only sessions and clears it on logout", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<EncryptionSettings />);
    await user.click(screen.getByRole("tab", { name: "Security" }));
    expect(screen.getByRole("link", { name: "Sign in to manage security" })).toHaveAttribute("href", "/auth?mode=cloud-login");
    expect(screen.queryByRole("button", { name: "Setup 2FA" })).toBeNull();
    Object.assign(auth, { isGuest: false, authMethod: "encryption", user: { id: "local" } });
    rerender(<EncryptionSettings />);
    expect(screen.queryByRole("button", { name: "Setup 2FA" })).toBeNull();
    Object.assign(auth, { authMethod: "legacy", user: { id: "signed-in" } });
    rerender(<EncryptionSettings />);
    expect(screen.getByRole("button", { name: "Setup 2FA" })).toBeVisible();
    Object.assign(auth, { isGuest: true, authMethod: "none", user: null });
    rerender(<EncryptionSettings />);
    expect(screen.queryByRole("button", { name: "Setup 2FA" })).toBeNull();
  });

  it("limits guest restore to the notebook backup picker", () => {
    const { container } = render(<EncryptionSettings />);
    expect(screen.getByRole("button", { name: "Download guest notebooks" })).toBeTruthy();
    const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const click = vi.spyOn(picker, "click").mockImplementation(() => {});
    screen.getByRole("button", { name: "Restore guest notebooks" }).click();
    expect(click).toHaveBeenCalledOnce();
    expect(screen.getByText(/empty browser library/)).toBeTruthy();
  });

  it("offers an account export without any local import and separates audio", () => {
    Object.assign(auth, { isGuest: false, authMethod: "legacy" });
    const { container } = render(<EncryptionSettings />);
    expect(screen.getByRole("button", { name: "Download account notebooks" })).toBeTruthy();
    expect(screen.getByText(/cannot be imported into an account/)).toBeTruthy();
    expect(screen.getByText(/Guest notebooks stay in this browser/)).toBeTruthy();
    expect(screen.getByText(/Audio is excluded/)).toBeTruthy();
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });

  it("does not offer an unsupported export for encrypted sessions", () => {
    Object.assign(auth, { isGuest: false, authMethod: "encryption" });
    render(<EncryptionSettings />);
    expect(screen.getByText(/unavailable for PIN/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /notebooks/i })).toBeNull();
  });
});
