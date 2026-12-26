import { useState } from 'react';
import { Download, Github, Headphones, Upload } from 'lucide-react';
import { exportAccountNotebooks } from '@/lib/storage/accountNotebookExport';
import { exportGuestNotebooks, restoreGuestNotebooks } from '@/lib/storage/guestNotebookBackup';
import { useNavigate } from 'react-router-dom';
import VisualEffectsSettings from '@/components/settings/VisualEffectsSettings';
import { LocalInferenceSettings } from '@/components/settings/LocalInferenceSettings';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { useAuth } from '@/hooks/useAuth';
import { useAuthState } from '@/hooks/useAuthState';
import { useTheme } from '@/hooks/useTheme';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { useQueryClient } from '@tanstack/react-query';
import { useEncryptionStore } from '@/stores/encryptionStore';
import { DeveloperSettings } from '@/components/settings/DeveloperSettings';

// Add proper accessibility descriptions for dialogs
const DIALOG_DESCRIPTIONS = {
  settings: "Manage your local model connection, account preferences, and storage usage",
  dataManagement: "Keep a private copy of your notebooks, sources, notes and chat in a readable JSON file.",
  about: "View information about the application including version and credits"
};

export function ProfileMenu() {
  const { signOut } = useAuth();
  const { isSignedIn, isGuest, user, authMethod } = useAuthState();
  const { theme, setTheme } = useTheme();
  const navigate = useNavigate();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { clearMasterKey } = useEncryptionStore();
  const [showSettings, setShowSettings] = useState(false);
  const [showAgentPairing, setShowAgentPairing] = useState(false);
  const [showDataManagement, setShowDataManagement] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [showVisualEffects, setShowVisualEffects] = useState(false);
  const [customName, setCustomName] = useState(() => localStorage.getItem('user_custom_name') || '');

  // User display
  const savedCustomName = !isGuest ? localStorage.getItem('user_custom_name') : null;
  const userInitials = isGuest ? 'G' : (savedCustomName || user?.displayName)?.substring(0, 2).toUpperCase() || 'G';
  const displayName = isGuest ? 'Guest' : (savedCustomName || user?.displayName || 'Guest');
  
  // Fix: Use unified auth state to determine status
  const displayEmail = isSignedIn 
    ? (user?.email || `Signed in (${authMethod === 'encryption' ? 'PIN/Passphrase' : 'Email'})`)
    : 'Not signed in';
  
  const isEmailVerified = user?.is_verified !== 0; // if undefined, assume verified (local mode)

  const handleSignOut = async () => {
    try {
      // Step 1: Clear encryption state first (synchronous)
      clearMasterKey();
      
      // Step 2: Sign out from legacy auth (async)
      await signOut();
      
      // Step 3: Clear all React Query cache (after auth cleared)
      queryClient.clear();
      
      toast({
        title: 'Signed out',
        description: 'You have been signed out successfully.',
      });
      
      // Step 4: Navigate to auth page (use setTimeout to ensure state is fully cleared)
      setTimeout(() => {
        navigate("/auth", { replace: true });
      }, 100);
    } catch (error) {
      console.error('Sign out error:', error);
      toast({
        title: 'Sign out failed',
        description: 'Failed to sign out. Please try again.',
        variant: 'destructive',
      });
    }
  };

  const handleSignIn = () => {
    navigate('/auth');
  };

  const handleSaveCustomName = () => {
    if (customName.trim()) {
      localStorage.setItem('user_custom_name', customName.trim());
      toast({
        title: 'Name updated',
        description: 'Your display name has been updated successfully.',
      });
      setShowSettings(false);
      // Force re-render by updating state
      window.location.reload();
    }
  };
  const [exporting, setExporting] = useState(false);

  const handleExportData = async () => {
    if (exporting || authMethod === 'encryption') return;
    setExporting(true);
    try {
      const data = isGuest ? exportGuestNotebooks() : await exportAccountNotebooks(user?.id ?? '');
      if (!data.notebooks.length) {
        toast({ title: 'No notebooks to download', description: isGuest
          ? 'This browser has no guest notebooks.' : 'This account has no notebooks on this server.' });
        return;
      }
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `studypod-${isGuest ? 'guest' : 'account'}-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast({ title: 'Notebook download started', description: 'Download recordings separately in Studio.' });
    } catch (error) {
      if (isGuest && error instanceof Error && error.message.startsWith('There are no guest notebooks')) {
        toast({ title: 'No notebooks to download', description: error.message });
        return;
      }
      toast({ title: 'Could not download notebooks', variant: 'destructive',
        description: isGuest ? 'Check that this browser can access your guest notebooks.' : 'Check your connection and sign in again.' });
    } finally {
      setExporting(false);
    }
  };

  const handleImportData = async (file?: File) => {
    if (!isGuest || !file) return;
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('Choose a guest backup up to 10 MB.');
      const restored = restoreGuestNotebooks(await file.text(), count =>
        window.confirm(`Restore ${count} guest notebook${count === 1 ? '' : 's'} on this device? Only continue if you trust this file.`));
      if (restored) window.location.reload();
    } catch (error) {
      toast({ title: 'Could not restore guest notebooks', variant: 'destructive',
        description: error instanceof Error ? error.message : 'Choose a StudyPod guest backup.' });
    }
  };

  const getStorageSize = () => {
    let total = 0;
    for (const key in localStorage) {
      if (Object.prototype.hasOwnProperty.call(localStorage, key)) {
        total += localStorage[key].length + key.length;
      }
    }
    return (total / 1024).toFixed(2); // KB
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button aria-label="Open profile menu" variant="ghost" className="relative h-11 w-11 rounded-full">
            <Avatar className="h-10 w-10">
              <AvatarFallback className="bg-primary text-primary-foreground">
                {userInitials}
              </AvatarFallback>
            </Avatar>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-56" align="end" forceMount>
          <DropdownMenuLabel className="font-normal">
            <div className="flex flex-col space-y-1">
              <p className="text-sm font-medium leading-none flex items-center gap-2">
                {displayName}
                {isSignedIn && !isEmailVerified && (
                   <span className="bg-destructive/10 text-destructive text-[10px] uppercase font-bold px-1.5 py-0.5 rounded-sm">Unverified</span>
                )}
              </p>
              <p className="text-xs leading-none text-muted-foreground">
                {displayEmail}
              </p>
            </div>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          
          {/* Settings */}
          <DropdownMenuItem onClick={() => setShowSettings(true)}>
            <i className="fi fi-rr-settings mr-2 h-4 w-4"></i>
            <span>Settings</span>
          </DropdownMenuItem>

          {/* Agent Pairing */}
          <DropdownMenuItem onClick={() => setShowAgentPairing(true)}>
            <i className="fi fi-rr-smartphone mr-2 h-4 w-4 text-blue-500"></i>
            <span className="font-medium text-blue-600 dark:text-blue-400">Agent Pairing</span>
          </DropdownMenuItem>

          {/* Theme Submenu */}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              {theme === 'dark' ? (
                <i className="fi fi-rr-moon mr-2 h-4 w-4"></i>
              ) : (
                <i className="fi fi-rr-sun mr-2 h-4 w-4"></i>
              )}
              <span>Theme</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem onClick={() => setTheme('light')}>
                <i className="fi fi-rr-sun mr-2 h-4 w-4"></i>
                <span>Light</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setTheme('dark')}>
                <i className="fi fi-rr-moon mr-2 h-4 w-4"></i>
                <span>Dark</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setTheme('system')}>
                <i className="fi fi-rr-settings mr-2 h-4 w-4"></i>
                <span>System</span>
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          {/* Visual Effects */}
          <DropdownMenuItem onClick={() => setShowVisualEffects(true)}>
            <i className="fi fi-rr-palette mr-2 h-4 w-4"></i>
            <span>Visual Effects</span>
          </DropdownMenuItem>

          {/* Data Management */}
          <DropdownMenuItem onClick={() => setShowDataManagement(true)}>
            <i className="fi fi-rr-database mr-2 h-4 w-4"></i>
            <span>Data Management</span>
          </DropdownMenuItem>

          <DropdownMenuItem asChild>
            <a href="https://github.com/SantanDon/studypod" target="_blank" rel="noopener noreferrer">
              <Github aria-hidden="true" className="mr-2 h-4 w-4" />
              StudyPod on GitHub
            </a>
          </DropdownMenuItem>

          {/* About */}
          <DropdownMenuItem onClick={() => setShowAbout(true)}>
            <i className="fi fi-rr-info mr-2 h-4 w-4"></i>
            <span>About</span>
          </DropdownMenuItem>

          <DropdownMenuSeparator />

          {/* Sign In / Sign Out */}
          {isSignedIn ? (
            <DropdownMenuItem onClick={handleSignOut}>
              <i className="fi fi-rr-sign-out-alt mr-2 h-4 w-4"></i>
              <span>Sign out</span>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onClick={handleSignIn}>
              <i className="fi fi-rr-sign-in-alt mr-2 h-4 w-4"></i>
              <span>Sign in</span>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Settings Dialog */}
      <Dialog open={showSettings} onOpenChange={setShowSettings}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Settings</DialogTitle>
            <DialogDescription>
              {DIALOG_DESCRIPTIONS.settings}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <LocalInferenceSettings />
            {!isGuest && (
              <div className="space-y-2">
                <Label htmlFor="custom-name">Display Name</Label>
                <Input 
                  id="custom-name" 
                  value={customName} 
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="Enter your name"
                />
                <Button onClick={handleSaveCustomName} className="w-full mt-2">
                  Save Name
                </Button>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="user-id">User ID</Label>
              <Input id="user-id" value={user?.id || 'N/A'} disabled className="font-mono text-xs" />
            </div>
            <div className="space-y-2">
              <Label>Auth Method</Label>
              <div className="text-sm text-muted-foreground">
                {authMethod === 'legacy' ? 'Email/Password' : authMethod === 'encryption' ? 'PIN/Passphrase' : 'Guest Mode'}
              </div>
            </div>
            <div className="space-y-2">
              <Label>Storage Used</Label>
              <div className="text-sm text-muted-foreground">
                {getStorageSize()} KB of local storage
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Data Management Dialog */}
      <Dialog open={showDataManagement} onOpenChange={setShowDataManagement}>
        <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Data Management</DialogTitle>
            <DialogDescription>
              {authMethod === 'encryption'
                ? 'Notebook downloads are unavailable for PIN and passphrase sessions.'
                : DIALOG_DESCRIPTIONS.dataManagement}
            </DialogDescription>
          </DialogHeader>
          {authMethod !== 'encryption' && (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                {isGuest ? 'Includes only guest notebooks in this browser.' : 'Includes this account on this server only. This file cannot be imported into an account.'}
              </p>
              <Button disabled={exporting} onClick={handleExportData} className="w-full min-h-11 whitespace-normal">
                <Download aria-hidden="true" className="mr-2 h-4 w-4 shrink-0" />
                {exporting ? 'Preparing download…' : isGuest ? 'Download guest notebooks' : 'Download account notebooks'}
              </Button>
            </div>
          )}
          <div className="flex items-start gap-3 rounded-lg bg-muted p-3 text-sm">
            <Headphones className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-medium">Save audio separately</p>
              <p className="mt-1 text-muted-foreground">Open a notebook, select a recording in Studio and choose Download. Audio is excluded from JSON files.</p>
            </div>
          </div>
          {isGuest && (
            <div className="space-y-3 border-t pt-4">
              <p className="text-sm text-muted-foreground">Restore a trusted guest file into an empty browser library. Existing notebooks and usage limits stay protected.</p>
              <input type="file" id="guest-restore" accept=".json,application/json" hidden
                onChange={event => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  void handleImportData(file);
                }} />
              <Button variant="outline" className="w-full min-h-11 whitespace-normal"
                onClick={() => document.getElementById('guest-restore')?.click()}>
                <Upload className="mr-2 h-4 w-4 shrink-0" aria-hidden="true" />
                Restore guest notebooks
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Agent Pairing Dialog */}
      <Dialog open={showAgentPairing} onOpenChange={setShowAgentPairing}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Agent Pairing & Developer Tools</DialogTitle>
            <DialogDescription>
              Connect autonomous agents and manage API access.
            </DialogDescription>
          </DialogHeader>
          <div className="py-4">
            <DeveloperSettings />
          </div>
        </DialogContent>
      </Dialog>

      {/* Visual Effects Dialog */}
      <VisualEffectsSettings 
        isOpen={showVisualEffects} 
        onClose={() => setShowVisualEffects(false)} 
      />

      {/* About Dialog */}
      <Dialog open={showAbout} onOpenChange={setShowAbout}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>About StudyPodLM</DialogTitle>
            <DialogDescription>
              {DIALOG_DESCRIPTIONS.about}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div>
              <h4 className="font-semibold mb-2">Version</h4>
              <p className="text-sm text-muted-foreground">1.0.0 (Local Mode)</p>
            </div>
            <div>
              <h4 className="font-semibold mb-2">Features</h4>
              <ul className="text-sm text-muted-foreground space-y-1">
                <li>AI-powered study assistant</li>
                <li>Podcast-style audio generation</li>
                <li>Document processing and analysis</li>
                <li>Smart note-taking with AI assistance</li>
                <li>Local, encrypted sync, and agent collaboration modes</li>
              </ul>
              <div className="mt-3 flex gap-3 text-xs">
                <a href="/privacy" className="text-primary underline">Privacy</a>
                <a href="/terms" className="text-primary underline">Terms</a>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

