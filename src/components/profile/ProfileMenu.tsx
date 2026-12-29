import { useState } from 'react';
import {
  Github,
  DatabaseIcon,
  InfoIcon,
  LogInIcon,
  LogOutIcon,
  MoonIcon,
  PaletteIcon,
  SettingsIcon,
  SmartphoneIcon,
  SunIcon,
} from 'lucide-react';
import { NotebookBackups } from './NotebookBackups';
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
  dataManagement: "Save notebook text and recordings separately. Store downloaded files somewhere private.",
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
      
      // Signing out unmounts the router. Drop any in-memory notebook state too.
      window.location.replace("/auth?mode=cloud-login");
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
    navigate('/auth?mode=cloud-login');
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
          <Button aria-label="Open profile menu" variant="ghost" className="relative h-11 w-11 max-sm:h-[44px] max-sm:w-[44px] max-sm:p-0 rounded-full">
            <Avatar className="h-10 w-10 max-sm:h-[40px] max-sm:w-[40px]">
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
            <SettingsIcon aria-hidden="true" className="mr-2 h-4 w-4" />
            <span>Settings</span>
          </DropdownMenuItem>

          {/* Agent Pairing */}
          <DropdownMenuItem onClick={() => setShowAgentPairing(true)}>
            <SmartphoneIcon aria-hidden="true" className="mr-2 h-4 w-4 text-blue-500" />
            <span className="font-medium text-blue-600 dark:text-blue-400">Agent Pairing</span>
          </DropdownMenuItem>

          {/* Theme Submenu */}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              {theme === 'dark' ? (
                <MoonIcon aria-hidden="true" className="mr-2 h-4 w-4" />
              ) : (
                <SunIcon aria-hidden="true" className="mr-2 h-4 w-4" />
              )}
              <span>Theme</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem onClick={() => setTheme('light')}>
                <SunIcon aria-hidden="true" className="mr-2 h-4 w-4" />
                <span>Light</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setTheme('dark')}>
                <MoonIcon aria-hidden="true" className="mr-2 h-4 w-4" />
                <span>Dark</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setTheme('system')}>
                <SettingsIcon aria-hidden="true" className="mr-2 h-4 w-4" />
                <span>System</span>
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          {/* Visual Effects */}
          <DropdownMenuItem onClick={() => setShowVisualEffects(true)}>
            <PaletteIcon aria-hidden="true" className="mr-2 h-4 w-4" />
            <span>Visual Effects</span>
          </DropdownMenuItem>

          {/* Backup */}
          <DropdownMenuItem onClick={() => setShowDataManagement(true)}>
            <DatabaseIcon aria-hidden="true" className="mr-2 h-4 w-4" />
            <span>Backup</span>
          </DropdownMenuItem>

          <DropdownMenuItem asChild>
            <a href="https://github.com/SantanDon/studypod" target="_blank" rel="noopener noreferrer">
              <Github aria-hidden="true" className="mr-2 h-4 w-4" />
              StudyPod on GitHub
            </a>
          </DropdownMenuItem>

          {/* About */}
          <DropdownMenuItem onClick={() => setShowAbout(true)}>
            <InfoIcon aria-hidden="true" className="mr-2 h-4 w-4" />
            <span>About</span>
          </DropdownMenuItem>

          <DropdownMenuSeparator />

          {/* Sign In / Sign Out */}
          {isSignedIn ? (
            <DropdownMenuItem onClick={handleSignOut}>
              <LogOutIcon aria-hidden="true" className="mr-2 h-4 w-4" />
              <span>Sign out</span>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onClick={handleSignIn}>
              <LogInIcon aria-hidden="true" className="mr-2 h-4 w-4" />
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

      {/* Backup Dialog */}
      <Dialog open={showDataManagement} onOpenChange={setShowDataManagement}>
        <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Backup</DialogTitle>
            <DialogDescription>
              {DIALOG_DESCRIPTIONS.dataManagement}
            </DialogDescription>
          </DialogHeader>
          <NotebookBackups />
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

