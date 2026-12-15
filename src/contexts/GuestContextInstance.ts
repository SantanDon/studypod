import { createContext } from "react";
import { GuestUsage } from "@/lib/utils/contextUtils";

export type GuestNotebookUsage = { sources: number; messages: number; podcasts?: number; flashcards?: number; quizzes?: number };

export interface GuestContextType {
  isGuest: boolean;
  usageAvailable: boolean;
  guestId: string | null;
  usage: GuestUsage;
  canCreateNotebook: boolean;
  remainingNotebooks: number;
  incrementUsage: (type: keyof GuestUsage, notebookId?: string) => void;
  releaseSourceSlot: (notebookId: string) => void;
  getNotebookUsage: (notebookId: string) => GuestNotebookUsage;
  migrateToUser: () => Promise<void>;
  showAuthPrompt: (feature: string) => void;
  authPromptOpen: boolean;
  authPromptFeature: string;
  closeAuthPrompt: () => void;
}

export const GuestContext = createContext<GuestContextType | undefined>(undefined);
