/**
 * Encryption Flow Component
 *
 * Orchestrates the encryption setup and authentication flow.
 * Determines whether to show account creation or authentication based on existing setup.
 */

import { useState, useEffect } from "react";
import AccountCreation from "./AccountCreation";
import { Authentication } from "./Authentication";
import { RecoveryAccess } from "./RecoveryAccess";

import { AccountSelector } from "./AccountSelector";

import { RecoveryView } from "../auth/RecoveryView";
import { useEncryptionStore } from "@/stores/encryptionStore";
import { Button } from "@/components/ui/button";
import { useLocation, useNavigate } from "react-router-dom";
import { listAllUserIds, getCurrentUserId } from "@/lib/encryption/userStorage";
import { CloudLogin } from "../auth/CloudLogin";

type FlowState =
  | "loading"
  | "select-account"
  | "create-account"
  | "authenticate"
  | "recovery-access"
  | "recover-account"
  | "unlocked"
  | "cloud-login"
  | "cloud-signup";

interface EncryptionFlowProps {
  onUnlocked?: () => void;
  allowGuest?: boolean;
}

export function EncryptionFlow({
  onUnlocked,
  allowGuest = true,
}: EncryptionFlowProps) {
  const [flowState, setFlowState] = useState<FlowState>("loading");
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const { isUnlocked } = useEncryptionStore();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    // Check if encryption is already set up
    const checkEncryptionSetup = () => {
      const userIds = listAllUserIds();
      const currentUserId = getCurrentUserId();
      const params = new URLSearchParams(location.search);
      const mode = params.get("mode");

      if (isUnlocked) {
        setFlowState("unlocked");
        onUnlocked?.();
      } else if (mode === "recover") {
        setFlowState("recover-account");
      } else if (mode === "create") {
        setFlowState("create-account");
      } else if (mode === "cloud-signup") {
        setFlowState("cloud-signup");
      } else if (mode === "cloud-login") {
        setFlowState("cloud-login");
      } else if (mode === "authenticate" && currentUserId && userIds.includes(currentUserId)) {
        setSelectedUserId(currentUserId);
        setFlowState("authenticate");
      } else if (userIds.length === 0) {
        // No accounts - show account creation
        setFlowState("create-account");
      } else if (userIds.length > 1 || !currentUserId) {
        // Multiple accounts or no current user - show account selector
        setFlowState("select-account");
      } else {
        // Single account with current user - show authentication
        setSelectedUserId(currentUserId);
        setFlowState("authenticate");
      }
    };

    checkEncryptionSetup();
  }, [isUnlocked, onUnlocked, location.search]);

  const handleAccountSelected = (userId: string) => {
    if (userId === "new") {
      // User wants to create a new account
      setFlowState("create-account");
    } else {
      // User selected an existing account
      setSelectedUserId(userId);
      setFlowState("authenticate");
    }
  };

  const handleAuthenticationSuccess = () => {
    setFlowState("unlocked");
    onUnlocked?.();
  };

  const handleShowRecovery = () => {
    setFlowState("recover-account");
  };

  const handleRecoverySuccess = () => {
    // After successful recovery, show authentication
    setFlowState("authenticate");
  };

  const handleRecoveryCancel = () => {
    setFlowState("authenticate");
  };

  const handleContinueAsGuest = () => {
    if (onUnlocked) {
      onUnlocked();
    } else {
      navigate("/", { replace: true });
    }
  };

  if (flowState === "loading") {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Loading...</p>
        </div>
      </div>
    );
  }

  if (flowState === "unlocked") {
    // User is authenticated - this component can be unmounted
    return null;
  }

  return (
    <div className="flex items-center justify-center min-h-screen bg-background p-4">
      <div className="w-full max-w-md space-y-4">
        {flowState === "select-account" && (
          <AccountSelector onAccountSelected={handleAccountSelected} />
        )}

        {flowState === "create-account" && <AccountCreation />}

        {flowState === "authenticate" && selectedUserId && (
          <Authentication
            userId={selectedUserId}
            onSuccess={handleAuthenticationSuccess}
            onRecoveryClick={handleShowRecovery}
          />
        )}

        {flowState === "recovery-access" && (
          <RecoveryAccess
            onSuccess={handleRecoverySuccess}
            onCancel={handleRecoveryCancel}
          />
        )}

        {flowState === "recover-account" && (
          <RecoveryView
            onBack={() => setFlowState(selectedUserId ? "authenticate" : "cloud-login")}
            onSuccess={handleAuthenticationSuccess}
          />
        )}

        {flowState === "cloud-login" && (
          <CloudLogin
            onSuccess={handleAuthenticationSuccess}
            onCancel={listAllUserIds().length ? () => setFlowState("select-account") : undefined}
            initialIsSignUp={false}
          />
        )}

        {flowState === "cloud-signup" && (
          <CloudLogin
            onSuccess={handleAuthenticationSuccess}
            onCancel={() => setFlowState("create-account")}
            initialIsSignUp={true}
          />
        )}

        {allowGuest &&
          (flowState === "select-account" ||
            flowState === "cloud-login" ||
            flowState === "create-account" ||
            flowState === "authenticate") && (
            <div className="text-center">
              <Button
                variant="ghost"
                onClick={handleContinueAsGuest}
                className="w-full"
              >
                Continue as Guest
              </Button>
              {(flowState === "authenticate" ||
                flowState === "create-account") && (
                <div className="flex flex-col gap-1 mt-4">
                  <Button
                    variant="link"
                    onClick={() => setFlowState("cloud-login")}
                    className="w-full text-blue-500"
                  >
                    Already have an account? Sign in
                  </Button>
                  <Button
                    variant="link"
                    onClick={() => setFlowState("cloud-signup")}
                    className="w-full text-blue-500 -mt-2"
                  >
                    Sign up with email
                  </Button>
                </div>
              )}
              <p className="text-sm text-muted-foreground mt-2">
                Guest notebooks stay in this browser.
              </p>
            </div>
          )}
      </div>
    </div>
  );
}
