import { RecoveryView } from "../auth/RecoveryView";

interface RecoveryAccessProps {
  onSuccess?: () => void;
  onCancel?: () => void;
}

function signIn() {
  window.location.assign("/auth?mode=cloud-login");
}

// Preserve the public component while keeping one recovery flow.
export function RecoveryAccess({ onSuccess, onCancel }: RecoveryAccessProps) {
  return <RecoveryView onBack={onCancel ?? signIn} onSuccess={onSuccess ?? signIn} />;
}
