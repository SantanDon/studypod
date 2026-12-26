import React, { useEffect, useState } from "react";
import { ApiService } from "@/services/apiService";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { Loader2, ShieldCheck, KeyRound, ArrowLeft } from "lucide-react";

interface RecoveryViewProps {
  onBack: () => void;
  onSuccess: () => void;
}

export const RecoveryView = ({ onBack, onSuccess }: RecoveryViewProps) => {
  const [step, setStep] = useState<"identify" | "reset">("identify");
  const [displayName, setDisplayName] = useState("");
  const [recoveryKey, setRecoveryKey] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [newPassphrase, setNewPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  
  const [loading, setLoading] = useState(false);
  const { recoverAccount, resetPassphrase } = useAuth();
  const { toast } = useToast();
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    let active = true;
    ApiService.supportsAccountRecovery(controller.signal)
      .catch(() => false)
      .then((supported) => {
        window.clearTimeout(timeout);
        if (active) setAvailable(supported);
      });
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);

  if (!available) {
    return (
      <section className="space-y-4 rounded-xl border bg-card p-6">
        <h2 className="text-2xl font-semibold tracking-tight">Account recovery</h2>
        <p role="status" className="text-sm leading-relaxed text-muted-foreground">
          {available === null ? "Checking recovery options…" :
            "Passphrase reset is unavailable here right now. Keep your recovery key and browser data. Encrypted files still need your original passphrase on the device where you saved them."}
        </p>
        <Button className="min-h-11 w-full" onClick={onBack}>Back to sign in</Button>
      </section>
    );
  }

  const handleRecover = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const data = await recoverAccount(displayName, recoveryKey);
      setRecoveryKey("");
      setResetToken(data.resetToken);
      setStep("reset");
      toast({
        title: "Recovery key verified",
        description: "Choose a new passphrase within 15 minutes.",
      });
    } catch (err) {
      toast({
        title: "Couldn’t verify your details",
        description: err instanceof Error ? err.message : "Check your recovery key and display name.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassphrase !== confirmPassphrase) {
      toast({
        title: "Mismatch",
        description: "Passphrases do not match.",
        variant: "destructive",
      });
      return;
    }

    setLoading(true);
    try {
      await resetPassphrase(resetToken, newPassphrase);
      toast({
        title: "Passphrase updated",
        description: "Sign in with your new passphrase to continue.",
      });
      onSuccess();
    } catch (err) {
      toast({
        title: "Reset Failed",
        description: err instanceof Error ? err.message : "Failed to reset passphrase",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500 max-w-md mx-auto p-6 bg-card rounded-xl border shadow-2xl">
      <div className="text-center space-y-2">
        <div className="flex justify-center">
          <div className="p-3 bg-emerald-500/10 rounded-full">
            <ShieldCheck className="w-8 h-8 text-emerald-500" />
          </div>
        </div>
        <h2 className="text-2xl font-semibold text-foreground tracking-tight">
          {step === "identify" ? "Recover your account" : "Choose a new passphrase"}
        </h2>
        <p className="text-sm text-muted-foreground">
          {step === "identify"
            ? "Use the key you saved when you created your account. This restores account access only."
            : "You’ll need to sign in again after changing your passphrase."}
          {" "}Encrypted files on this device still need your original passphrase.
        </p>
      </div>

      {step === "identify" ? (
        <form key="identify" onSubmit={handleRecover} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="displayName">Display name</Label>
            <Input
              id="displayName"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              disabled={loading}
              required
              className="bg-background/50 border-emerald-500/20 focus:border-emerald-500"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="recoveryKey">Recovery key or 24-word phrase</Label>
            <Input
              id="recoveryKey"
              type="password"
              autoComplete="off"
              maxLength={512}
              value={recoveryKey}
              onChange={(e) => setRecoveryKey(e.target.value)}
              placeholder="Paste your saved key or phrase"
              disabled={loading}
              required
            />
          </div>

          <div className="pt-2 flex flex-col gap-2">
            <Button type="submit" className="min-h-11 w-full" disabled={loading}>
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Checking key…
                </>
              ) : (
                <>
                  <KeyRound className="w-4 h-4 mr-2" />
                  Verify key
                </>
              )}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={onBack}
              disabled={loading}
              className="text-muted-foreground"
            >
              <ArrowLeft className="w-4 h-4 mr-2" />
              Back to sign in
            </Button>
          </div>
        </form>
      ) : (
        <form key="reset" onSubmit={handleReset} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="newPassphrase">New passphrase</Label>
            <Input
              id="newPassphrase"
              autoComplete="new-password"
              type="password"
              value={newPassphrase}
              onChange={(e) => setNewPassphrase(e.target.value)}
              placeholder="At least 8 characters"
              disabled={loading}
              required
              minLength={8}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="confirmPassphrase">Confirm new passphrase</Label>
            <Input
              id="confirmPassphrase"
              autoComplete="new-password"
              type="password"
              value={confirmPassphrase}
              onChange={(e) => setConfirmPassphrase(e.target.value)}
              placeholder="Repeat your new passphrase"
              disabled={loading}
              required
              minLength={8}
            />
          </div>

          <div className="pt-2">
            <Button type="submit" className="min-h-11 w-full" disabled={loading}>
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Updating passphrase…
                </>
              ) : (
                "Update passphrase"
              )}
            </Button>
            <Button type="button" variant="ghost" className="min-h-11 w-full" onClick={onBack} disabled={loading}>
              Back to sign in
            </Button>
          </div>
        </form>
      )}
    </div>
  );
};
