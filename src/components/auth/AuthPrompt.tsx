import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useGuest } from '@/hooks/useGuest';
import { GUEST_LIMITS } from '@/lib/utils/contextUtils';
import { useNavigate } from 'react-router-dom';
import { BookOpen, MessageSquare, FileText, Download, Info } from 'lucide-react';

const signUpPath = '/auth?mode=cloud-signup';
const signInPath = '/auth?mode=cloud-login';

function guestLimit(feature: string, usageAvailable: boolean) {
  if (!usageAvailable) {
    return {
      Icon: Info,
      title: 'Guest storage unavailable',
      detail: 'Check that this browser allows site data, then refresh and try again.',
    };
  }

  switch (feature) {
    case 'notebooks':
    case 'create notebook':
      return {
        Icon: BookOpen,
        title: 'Guest notebook limit',
        detail: `You can create up to ${GUEST_LIMITS.notebooks} guest notebooks in this browser.`,
      };
    case 'add more sources':
      return {
        Icon: FileText,
        title: 'Guest source limit',
        detail: `You can add up to ${GUEST_LIMITS.sourcesPerNotebook} sources per guest notebook.`,
      };
    case 'send more messages':
      return {
        Icon: MessageSquare,
        title: 'Guest message limit',
        detail: `You can send up to ${GUEST_LIMITS.messagesPerNotebook} messages per guest notebook.`,
      };
    default:
      return { Icon: Info, title: 'Guest limit reached', detail: 'You can still read your guest notebooks.' };
  }
}

export const AuthPromptModal = () => {
  const { authPromptOpen, authPromptFeature, closeAuthPrompt, usageAvailable } = useGuest();
  const navigate = useNavigate();
  const { Icon, title, detail } = guestLimit(authPromptFeature, usageAvailable);

  const openAccount = (path: string) => {
    closeAuthPrompt();
    navigate(path);
  };

  return (
    <Dialog open={authPromptOpen} onOpenChange={closeAuthPrompt}>
      <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-xl p-5 sm:p-6">
        <DialogHeader className="space-y-3 text-left">
          <DialogTitle className="flex items-center gap-2 pr-6 text-lg">
            <Icon aria-hidden="true" className="h-5 w-5 shrink-0 text-primary" />
            {title}
          </DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-3 text-sm leading-relaxed">
              <p className="font-medium text-foreground">{detail}</p>
              <p>
                Your guest notebooks stay in this browser, separate from your account.
                To return after signing in, sign out and choose <strong>Continue as Guest</strong>.
              </p>
              <p className="flex gap-2 rounded-lg bg-muted p-3 text-foreground">
                <Download aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  To back up your work, open the profile menu and choose <strong>Backup</strong>,
                  then <strong>Download guest notebooks</strong>.
                </span>
              </p>
            </div>
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2 sm:grid-cols-2">
          <Button type="button" onClick={() => openAccount(signUpPath)} className="h-auto min-h-11 whitespace-normal">
            Create account
          </Button>
          <Button type="button" variant="outline" onClick={() => openAccount(signInPath)} className="h-auto min-h-11 whitespace-normal">
            Sign in
          </Button>
          <Button type="button" variant="ghost" onClick={closeAuthPrompt} className="h-auto min-h-11 whitespace-normal sm:col-span-2">
            Continue as Guest
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export const GuestBanner = () => {
  const { isGuest, remainingNotebooks, usageAvailable } = useGuest();
  const navigate = useNavigate();

  if (!isGuest) return null;

  return (
    <div role="region" aria-label="Guest account" data-guest-banner className="shrink-0 border-b bg-muted/60 px-4">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-2">
        <div className="text-xs text-muted-foreground">
          Guest{usageAvailable && ` · ${remainingNotebooks} notebook${remainingNotebooks !== 1 ? 's' : ''} left`}
        </div>
        <Button type="button" variant="link" size="sm" onClick={() => navigate(signUpPath)} className="min-h-11 px-0">
          Create account
        </Button>
      </div>
    </div>
  );
};
