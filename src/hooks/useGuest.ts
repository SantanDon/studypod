import { useContext } from "react";
import { GuestContext } from "@/contexts/GuestContextInstance";
import { GUEST_LIMITS } from "@/lib/utils/contextUtils";

export const useGuest = () => {
  const context = useContext(GuestContext);
  if (context === undefined) {
    throw new Error('useGuest must be used within a GuestProvider');
  }
  return context;
};

// Helper hook for checking specific notebook limits
export const useNotebookLimits = (notebookId: string | undefined) => {
  const { isGuest, usageAvailable, getNotebookUsage, showAuthPrompt } = useGuest();
  
  if (!isGuest) {
    return {
      canAddSource: true,
      canSendMessage: true,
      canGeneratePodcast: true,
      canCreateFlashcards: true,
      canCreateQuiz: true,
      sourcesUsed: 0,
      messagesUsed: 0,
      sourcesRemaining: Infinity,
      messagesRemaining: Infinity,
      checkSourceLimit: () => true,
      checkMessageLimit: () => true,
    };
  }

  // A missing notebook cannot own an allowance or receive a source/message.
  if (!notebookId || !usageAvailable) {
    return {
      canAddSource: false, canSendMessage: false, canGeneratePodcast: false,
      canCreateFlashcards: false, canCreateQuiz: false,
      sourcesUsed: 0, messagesUsed: 0, sourcesRemaining: 0, messagesRemaining: 0,
      checkSourceLimit: () => false, checkMessageLimit: () => false,
    };
  }
  const usage = getNotebookUsage(notebookId);
  const sourcesRemaining = Math.max(0, GUEST_LIMITS.sourcesPerNotebook - usage.sources);
  const messagesRemaining = Math.max(0, GUEST_LIMITS.messagesPerNotebook - usage.messages);

  return {
    canAddSource: sourcesRemaining > 0,
    canSendMessage: messagesRemaining > 0,
    canGeneratePodcast: (usage.podcasts || 0) < GUEST_LIMITS.podcastsPerNotebook,
    canCreateFlashcards: (usage.flashcards || 0) < GUEST_LIMITS.flashcardsPerNotebook,
    canCreateQuiz: (usage.quizzes || 0) < GUEST_LIMITS.quizzesPerNotebook,
    sourcesUsed: usage.sources,
    messagesUsed: usage.messages,
    sourcesRemaining,
    messagesRemaining,
    checkSourceLimit: () => {
      if (sourcesRemaining <= 0) {
        showAuthPrompt('add more sources');
        return false;
      }
      return true;
    },
    checkMessageLimit: () => {
      if (messagesRemaining <= 0) {
        showAuthPrompt('send more messages');
        return false;
      }
      return true;
    },
  };
};
