import { ArrowLeft, Code2, Download, Shield, Sparkles } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { NotebookBackups } from '../profile/NotebookBackups';
import { SecurityLogs } from './SecurityLogs';
import { useAuthState } from '@/hooks/useAuthState';
import { MfaSettings } from './MfaSettings';
import { DeveloperSettings } from '../settings/DeveloperSettings';
import { ChatGPTSettings } from '../settings/ChatGPTSettings';
import { LocalInferenceSettings } from '../settings/LocalInferenceSettings';
import { CloudInferenceSettings } from '../settings/CloudInferenceSettings';
import { PersonalProviderConnection } from '../settings/PersonalProviderConnection';

const sections = [
  { id: 'backup', name: 'Backup', icon: Download },
  { id: 'security', name: 'Security', icon: Shield },
  { id: 'models', name: 'Models', icon: Sparkles },
  { id: 'developer', name: 'Developer', icon: Code2 },
];

export function EncryptionSettings() {
  const { user, authMethod, isGuest } = useAuthState();
  const accountId = !isGuest && authMethod === 'legacy' && user?.id !== 'unknown' ? user?.id : null;
  return (
    <main className="container mx-auto max-w-4xl space-y-6 px-4 py-6 sm:py-10">
      <header>
        <a href="/" className="inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground hover:underline">
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          Back to notebooks
        </a>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Settings</h1>
      </header>

      <Tabs defaultValue="backup" className="space-y-6">
        <TabsList aria-label="Settings" className="grid h-auto w-full grid-cols-2 sm:grid-cols-4">
          {sections.map(({ id, name, icon: Icon }) => (
            <TabsTrigger key={id} value={id} className="h-auto min-h-11 min-w-0 flex-wrap gap-2 whitespace-normal px-1 py-2">
              <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="backup">
          <Card>
            <CardHeader>
              <h2 className="text-2xl font-semibold leading-none tracking-tight">Notebook backups</h2>
              <CardDescription>
                A notebook file contains readable text, including sources, notes and chat. Store it somewhere private.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <NotebookBackups />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="security">
          <h2 className="sr-only">Account security</h2>
          <div className="space-y-6">
            {accountId ? <MfaSettings key={accountId} /> : (
              <Card>
                <CardHeader>
                  <h3 className="font-semibold">Two-factor authentication</h3>
                  <CardDescription>Sign in to protect your StudyPod account with an authenticator app. Notebooks saved in this browser stay on this device.</CardDescription>
                </CardHeader>
                <CardContent>
                  <a href="/auth?mode=cloud-login" className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4">Sign in to manage security</a>
                </CardContent>
              </Card>
            )}
            <details className="rounded-lg border p-4">
              <summary className="cursor-pointer font-medium">Security history on this device</summary>
              <p className="my-3 text-sm text-muted-foreground">Shows only events previously saved in this browser. This history may be incomplete.</p>
              <SecurityLogs />
            </details>
          </div>
        </TabsContent>

        <TabsContent value="models">
          <h2 className="sr-only">Models and providers</h2>
          <div className="space-y-6">
            <ChatGPTSettings />
            <LocalInferenceSettings />
            <PersonalProviderConnection />
            <CloudInferenceSettings />
          </div>
        </TabsContent>

        <TabsContent value="developer">
          <h2 className="sr-only">Developer tools</h2>
          <DeveloperSettings />
        </TabsContent>
      </Tabs>

      <footer className="flex gap-4 text-sm text-muted-foreground">
        <a href="/privacy" className="underline underline-offset-4">Privacy</a>
        <a href="/terms" className="underline underline-offset-4">Terms</a>
      </footer>
    </main>
  );
}
