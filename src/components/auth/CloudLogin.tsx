import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { useAuth } from "@/hooks/useAuth";
import { ApiService } from "@/services/apiService";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Globe, Mail, Shield, RefreshCw } from "lucide-react";

interface CloudLoginProps {
  onSuccess?: () => void;
  onCancel?: () => void;
  onRecover?: () => void;
  initialIsSignUp?: boolean;
  initialUseName?: boolean;
}

export const CloudLogin = ({
  onSuccess,
  onCancel,
  onRecover,
  initialIsSignUp = false,
  initialUseName = false,
}: CloudLoginProps) => {
  const [isSignUp, setIsSignUp] = useState(initialIsSignUp);
  const [useName, setUseName] = useState(initialUseName);
  const byName = !isSignUp && useName;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [tosAccepted, setTosAccepted] = useState(false);
  const [marketingConsent, setMarketingConsent] = useState(false);

  const [loading, setLoading] = useState(false);
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);

  const { signIn, signInWithCloud, error, mfaRequired, verifyMfa } = useAuth();
  const [mfaCode, setMfaCode] = useState("");
  const [isVerifyingMfa, setIsVerifyingMfa] = useState(false);
  const { toast } = useToast();

  const handleCloudLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setUnverifiedEmail(null);

    // Basic validation
    if (isSignUp && !tosAccepted) {
      toast({
        title: "Terms Required",
        description:
          "You must agree to the Terms of Service to create an account.",
        variant: "destructive",
      });
      setLoading(false);
      return;
    }

    try {
      if (isSignUp) {
        // --- SIGN UP ---
        const data = await ApiService.signup({
          email,
          password,
          displayName,
          emailConsent: marketingConsent,
        });

        if (data.user) {
          signInWithCloud(data.user);
          toast({ title: "Account Created", description: "Your study workspace is ready." });
          onSuccess?.();
        } else {
          toast({
            title: "Account Created",
            description: "Check your email to verify your account before logging in.",
          });
          setIsSignUp(false);
        }
      } else {
        // --- SIGN IN ---
        const signedIn = await signIn(byName
          ? { displayName, passphrase: password }
          : { email: email.trim(), password });
        if (signedIn) {
          onSuccess?.();
        }
      }
    } catch (err) {
      console.error("Cloud auth error:", err);
      const error = err as { message?: string };
      const errMessage = error.message || "An unexpected error occurred";

      toast({
        title: isSignUp ? "Sign Up Failed" : "Login Failed",
        description: errMessage,
        variant: "destructive",
      });

      // Show resend button if the specific unverified error occurs
      if (!isSignUp && errMessage.toLowerCase().includes("not verified")) {
        setUnverifiedEmail(email);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mfaCode.length !== 6) return;

    setIsVerifyingMfa(true);
    const success = await verifyMfa(mfaCode);
    setIsVerifyingMfa(false);

    if (success) {
      toast({
        title: "MFA Verified",
        description: "Welcome back!",
      });
      onSuccess?.();
    }
  };

  const handleResendVerification = async () => {
    if (!unverifiedEmail) return;

    setLoading(true);
    try {
      await ApiService.resendVerification(unverifiedEmail);
      toast({
        title: "Verification Email Sent",
        description: `Check ${unverifiedEmail} for a new verification link.`,
      });
    } catch (err) {
      toast({
        title: "Could Not Resend Email",
        description:
          err instanceof Error ? err.message : "Please try again shortly.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  if (mfaRequired) {
    return (
      <div className="space-y-6 animate-in fade-in-0 slide-in-from-bottom-2 duration-300">
        <div className="space-y-2 text-center">
          <div className="mx-auto w-12 h-12 rounded-full bg-blue-500/10 flex items-center justify-center mb-4">
            <Shield className="w-6 h-6 text-blue-500" />
          </div>
          <h2 className="text-2xl font-semibold tracking-tight">
            Two-Factor Auth
          </h2>
          <p className="text-sm text-muted-foreground">
            Enter the 6-digit code from your authenticator app
          </p>
        </div>

        <form onSubmit={handleMfaSubmit} className="space-y-4">
          <div className="space-y-2">
            <Input
              type="text"
              placeholder="000 000"
              maxLength={6}
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ""))}
              className="h-12 text-center text-2xl tracking-[0.3em] font-mono"
              autoFocus
              required
            />
          </div>

          <Button
            type="submit"
            className="w-full h-11 premium-gradient-button"
            disabled={isVerifyingMfa || mfaCode.length !== 6}
          >
            {isVerifyingMfa ? (
              <>
                <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                Verifying...
              </>
            ) : (
              "Verify Securely"
            )}
          </Button>

          {error && (
            <p className="text-sm font-medium text-destructive text-center">
              {error}
            </p>
          )}

          <Button
            type="button"
            variant="ghost"
            className="w-full h-11"
            onClick={() => window.location.reload()}
          >
            Back to Login
          </Button>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="text-center space-y-2">
        <div className="flex justify-center">
          <div className="p-3 bg-blue-500/10 rounded-full">
            <Globe className="w-8 h-8 text-blue-500" />
          </div>
        </div>
        <h2 className="text-2xl font-semibold text-foreground">
          {isSignUp ? "Create your StudyPod account" : "Welcome back to StudyPod"}
        </h2>
        <p className="text-sm text-muted-foreground">
          {isSignUp
            ? "Keep your notebooks together across devices."
            : "Sign in to continue with your saved notebooks."}
        </p>
      </div>

      <form onSubmit={handleCloudLogin} className="space-y-4">
        {!isSignUp && (
          <div role="group" aria-label="Sign in with" className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
            {["Email", "Display name"].map((label, index) => (
              <button type="button" key={label} disabled={loading}
                aria-pressed={byName === (index === 1)}
                className="min-h-11 rounded-lg text-sm font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                onClick={() => {
                  if (byName === (index === 1)) return;
                  setUseName(index === 1);
                  setPassword("");
                  setUnverifiedEmail(null);
                }}>
                {label}
              </button>
            ))}
          </div>
        )}
        {(isSignUp || byName) && (
          <div className="space-y-2">
            <Label htmlFor="displayName">Display Name</Label>
            <Input
              id="displayName"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Your name"
              disabled={loading}
              autoComplete={byName ? "username" : "nickname"}
              autoCapitalize="none"
              required
            />
          </div>
        )}

        {!byName && <div className="space-y-2">
          <Label htmlFor="email">Email Address</Label>
          <Input
            id="email"
            type="email"
            autoComplete={isSignUp ? "email" : "username"}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@example.com"
            disabled={loading}
            required
          />
        </div>}

        <div className="space-y-2">
          <Label htmlFor="password">{byName ? "Passphrase" : "Password"}</Label>
          <Input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={isSignUp ? "new-password" : "current-password"}
            placeholder={byName ? "Enter your passphrase" : "Enter your password"}
            disabled={loading}
            required
            minLength={isSignUp ? 8 : 6}
          />
          {byName && onRecover && (
            <div className="flex justify-end mt-1">
              <Button
                type="button"
                variant="link"
                className="text-sm min-h-11 px-1"
                onClick={onRecover}
              >
                Forgot passphrase?
              </Button>
            </div>
          )}
        </div>

        {isSignUp && (
          <div className="space-y-4 py-2">
            <div className="flex items-center space-x-2">
              <Checkbox
                id="tosAccepted"
                checked={tosAccepted}
                onCheckedChange={(checked) =>
                  setTosAccepted(checked as boolean)
                }
                disabled={loading}
              />
              <label
                htmlFor="tosAccepted"
                className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
              >
                I agree to the{" "}
                <a
                  href="/terms"
                  target="_blank"
                  rel="noreferrer"
                  className="underline"
                >
                  Terms of Service
                </a>{" "}
                (required)
              </label>
            </div>

            <div className="flex items-center space-x-2">
              <Checkbox
                id="marketingConsent"
                checked={marketingConsent}
                onCheckedChange={(checked) =>
                  setMarketingConsent(checked as boolean)
                }
                disabled={loading}
              />
              <label
                htmlFor="marketingConsent"
                className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
              >
                I'd like to receive product updates from StudyPod (optional)
              </label>
            </div>
          </div>
        )}

        <div className="pt-2 flex flex-col gap-2">
          <Button type="submit" className="w-full min-h-11" disabled={loading}>
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                {isSignUp ? "Creating Account..." : "Authenticating..."}
              </>
            ) : isSignUp ? (
              "Create Account"
            ) : (
              "Sign in"
            )}
          </Button>

          {unverifiedEmail && !isSignUp && (
            <Button
              type="button"
              variant="outline"
              onClick={handleResendVerification}
              disabled={loading}
              className="w-full border-yellow-500/50 hover:bg-yellow-500/10 text-yellow-600 dark:text-yellow-400 mt-2"
            >
              <Mail className="w-4 h-4 mr-2" />
              Resend Verification Email
            </Button>
          )}

          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setIsSignUp(!isSignUp);
              setUseName(false);
              setPassword("");
              setUnverifiedEmail(null);
            }}
            disabled={loading}
          >
            {isSignUp
              ? "Already have an account? Sign In"
              : "Need an account? Sign Up"}
          </Button>

          {onCancel && !isSignUp && (
            <Button
              type="button"
              variant="link"
              onClick={onCancel}
              disabled={loading}
              className="text-sm text-muted-foreground"
            >
              Unlock on this device
            </Button>
          )}
        </div>
      </form>
    </div>
  );
};
