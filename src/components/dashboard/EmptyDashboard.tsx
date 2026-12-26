import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { Plus, FileText, MessageCircle, Headphones, ArrowRight } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useNotebooks } from "@/hooks/useNotebooks";
import { useGuest } from "@/hooks/useGuest";
import { useToast } from "@/hooks/use-toast";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { revisionGuide } from '@/lib/chat/guestPassage';

const paragraphs = revisionGuide.content.split('\n\n');
const examples = [
  { paragraph: 0, question: revisionGuide.questions[1] },
  { paragraph: 2, question: revisionGuide.questions[2] },
  { paragraph: 4, question: revisionGuide.questions[0] },
].map(({ paragraph, question }) => {
  const [day, passage] = paragraphs[paragraph].split(' — ');
  return { day, passage, question };
});

const EmptyDashboard = () => {
  const [dayIndex, setDayIndex] = useState(2);
  const navigate = useNavigate();
  const { createNotebookAsync, isCreating, joinNotebookAsync, isJoining } = useNotebooks();
  const { canCreateNotebook, showAuthPrompt, isGuest, remainingNotebooks } = useGuest();
  const { toast } = useToast();

  const [isJoinOpen, setIsJoinOpen] = useState(false);
  const [joinCodeInput, setJoinCodeInput] = useState('');

  const handleCreateNotebook = async (revisionPlanner = false) => {

    // Check guest limit
    if (isGuest && !canCreateNotebook) {
      showAuthPrompt('create notebook');
      return;
    }

    // Generate a better default title with date
    const now = new Date();
    const dateStr = now.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    const title = `New Notebook - ${dateStr}`;

    try {
      const notebook = await createNotebookAsync({
        title: revisionPlanner ? revisionGuide.title : title,
        description: revisionPlanner ? revisionGuide.description : "Add sources and start exploring",
        revisionPlanner,
      });
      navigate(`/notebook/${notebook.id}`);
    } catch (error) {
      toast({
        title: "Error creating notebook",
        description: error instanceof Error ? error.message : "Unknown error",
        variant: "destructive",
      });
    }
  };

  const handleJoinNotebook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCodeInput.trim()) return;

    try {
      const data = await joinNotebookAsync(joinCodeInput.trim());
      toast({
        title: "Joined notebook!",
        description: `Successfully joined "${data.title || 'shared notebook'}"`,
      });
      setIsJoinOpen(false);
      setJoinCodeInput('');
      navigate(`/notebook/${data.id}`);
    } catch (err: unknown) {
      console.error(err);
      toast({
        title: "Failed to join",
        description: err instanceof Error ? err.message : "Invalid or expired join code",
        variant: "destructive",
      });
    }
  };
  return (
    <section className="text-[#24213b] dark:text-foreground">
      <div className="grid items-center gap-9 pb-8 pt-3 sm:gap-12 sm:py-12 lg:grid-cols-[.94fr_1.06fr] lg:gap-9 lg:py-16 xl:gap-14">
        <div className="sm:mx-auto sm:w-full sm:max-w-xl lg:mx-0">
          <h1 className="font-serif text-[2.8rem] leading-[1.03] tracking-[-.045em] sm:text-[4rem] xl:text-[4.65rem]">
            Start your first <em className="block text-[#5746c2] dark:text-violet-300">notebook</em>
          </h1>
          <p className="mt-4 max-w-md text-base leading-relaxed text-[#57546a] dark:text-muted-foreground sm:mt-6 sm:text-lg">
            Bring a PDF, a link or your notes. Ask a question, jump to the passage, or listen to it as a podcast.
          </p>
          <div className="mt-6 flex flex-wrap gap-3 sm:mt-8">
            <Button onClick={() => handleCreateNotebook()} disabled={isCreating} size="lg"
              className="h-12 w-full gap-2 rounded-xl bg-[#5545bf] px-6 text-base font-semibold text-white shadow-sm transition-colors hover:bg-[#40319d] sm:w-auto">
              <Plus className="size-5" aria-hidden /> Create notebook
            </Button>
            {!isGuest && <Button onClick={() => setIsJoinOpen(true)} size="lg" variant="outline" className="h-12 rounded-xl" disabled={isJoining}>Join notebook</Button>}
          </div>
          {isGuest && (
            <p className="mt-3 text-sm text-[#676375] dark:text-muted-foreground">
              <span className="md:hidden">{remainingNotebooks} notebook{remainingNotebooks === 1 ? '' : 's'} left · </span>
              Saved in this browser
            </p>
          )}
        </div>

        <section aria-labelledby="planner-title" className="relative isolate mx-auto w-full max-w-xl rounded-[1.75rem] bg-[#e7e3fa] px-4 py-6 sm:px-10 sm:py-10 dark:bg-[#26223c]">
          <div aria-hidden className="absolute inset-0 -z-10 rounded-[inherit] opacity-35 [background-image:radial-gradient(#9285d2_1px,transparent_1px)] [background-size:15px_15px]" />
          <div className="relative">
            <div aria-hidden className="absolute inset-0 -z-10 rotate-[-3deg] rounded-2xl bg-[#8374da] shadow-sm" />
            <div aria-hidden className="absolute inset-0 -z-10 rotate-[2deg] rounded-2xl border border-[#c7bfee] bg-[#faf9ff] dark:bg-indigo-950" />
            <div className="relative rounded-2xl border border-[#d5cfed] bg-white px-4 py-5 shadow-[0_10px_25px_-12px_rgba(51,33,112,.32)] sm:px-7 sm:py-7 dark:border-border dark:bg-card">
              <svg className="absolute -top-px right-6 h-10 w-6 sm:right-8" viewBox="0 0 24 40" aria-hidden>
                <path fill="#ebad54" d="M0 0h24v40l-12-8-12 8z" />
              </svg>
              <p className="text-xs font-semibold uppercase tracking-[.14em] text-[#6455b1] dark:text-violet-300">Sample notebook</p>
              <h2 id="planner-title" className="mb-4 mt-1 pr-2 font-serif text-[1.55rem] leading-tight tracking-tight sm:text-3xl">{revisionGuide.title}</h2>
              <div role="group" aria-label="Preview a day" className="flex border-b border-border">
                {examples.map(({ day }, index) => (
                  <button type="button" key={day} aria-pressed={dayIndex === index} onClick={() => setDayIndex(index)}
                    className="min-h-11 flex-1 border-b-2 border-transparent px-0.5 text-[.8rem] font-medium text-muted-foreground transition-colors hover:bg-muted focus-visible:outline-offset-2 aria-pressed:border-[#6252ce] aria-pressed:text-[#5040b3] sm:text-sm dark:aria-pressed:text-violet-300">
                    {day}
                  </button>
                ))}
              </div>
              <div aria-live="polite" aria-atomic="true" className="grid py-5">
                {examples.map(({ day, question, passage }, index) => (
                  <div key={day} aria-hidden={dayIndex !== index}
                    className="col-start-1 row-start-1 opacity-100 motion-safe:transition-opacity motion-safe:duration-200 aria-hidden:invisible aria-hidden:opacity-0">
                    <p className="mb-3 text-base font-semibold leading-snug">{question}</p>
                    <blockquote className="border-l-[3px] border-[#c6baee] pl-3 text-sm leading-relaxed text-[#555267] dark:text-muted-foreground">
                      <mark className="bg-[#fff0c8] text-[#433524] dark:bg-amber-950 dark:text-amber-100">{passage.slice(0, passage.indexOf('.') + 1)}</mark>
                      {passage.slice(passage.indexOf('.') + 1)}
                    </blockquote>
                  </div>
                ))}
              </div>
              {isGuest && (
                <>
                  <Button onClick={() => handleCreateNotebook(true)} disabled={isCreating} variant="outline" aria-describedby="planner-cost"
                    className="h-11 w-full gap-2 rounded-xl border-[#d5cfed] bg-[#f6f4ff] text-[#5040b3] hover:bg-[#ede9ff] hover:text-[#40319d] dark:border-border dark:bg-secondary dark:text-violet-200">
                    Try the revision planner <ArrowRight className="size-4" aria-hidden />
                  </Button>
                  <p id="planner-cost" className="mt-2 text-center text-xs text-muted-foreground">{canCreateNotebook ? 'Uses one guest notebook' : 'Sign in to create another notebook'}</p>
                </>
              )}
            </div>
          </div>
        </section>
      </div>
      <ul className="grid gap-5 border-t border-[#dbd8e1] py-6 sm:py-8 md:grid-cols-3 dark:border-border">
        {[
          { Icon: FileText, title: 'Sources', detail: 'Keep files and links together.' },
          { Icon: MessageCircle, title: 'Chat', detail: 'Check answers against your sources.' },
          { Icon: Headphones, title: 'Studio', detail: 'Make podcasts and audiobooks.' },
        ].map(({ Icon, title, detail }) => (
          <li key={title} className="flex items-start gap-3">
            <Icon aria-hidden className="mt-1 size-5 shrink-0 text-[#6555bd] dark:text-violet-300" />
            <div><h2 className="font-semibold">{title}</h2><p className="mt-1 text-sm text-[#615e70] dark:text-muted-foreground">{detail}</p></div>
          </li>
        ))}
      </ul>

      <Dialog open={isJoinOpen} onOpenChange={setIsJoinOpen}>
        <DialogContent className="sm:max-w-md bg-white dark:bg-card border border-border rounded-2xl shadow-xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-medium text-foreground">Join shared notebook</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              Enter the 6-character shared join code to access your teammate's research package.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleJoinNotebook} className="space-y-4 pt-2">
            <label htmlFor="empty-join-code" className="block text-sm font-medium">Join code</label>
            <Input id="empty-join-code"
              placeholder="e.g. A4K9B2"
              value={joinCodeInput}
              onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
              maxLength={6}
              className="font-mono text-center text-lg tracking-widest uppercase h-12 rounded-xl"
              disabled={isJoining}
              autoFocus
            />
            <div className="flex justify-end space-x-3">
              <Button type="button" variant="ghost" onClick={() => setIsJoinOpen(false)} disabled={isJoining} className="rounded-xl">
                Cancel
              </Button>
              <Button type="submit" disabled={isJoining || joinCodeInput.length < 6} className="bg-black hover:bg-gray-800 text-white rounded-xl px-6">
                {isJoining ? 'Joining...' : 'Join'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
};
export default EmptyDashboard;
