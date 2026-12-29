import { RefreshCwIcon, ThumbsDownIcon, ThumbsUpIcon, ZapIcon } from 'lucide-react';
import React, { useState, useCallback, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { motion, AnimatePresence } from 'framer-motion';
import { Flashcard } from '@/types/flashcard';
import { cn } from '@/lib/utils';

interface FlashcardViewProps {
  cards: Flashcard[];
  deckId: string;
  onReview: (deckId: string, cardId: string, quality: 0 | 1 | 2 | 3 | 4 | 5) => void | Promise<unknown>;
  onClose: () => void;
  isReviewing?: boolean;
}

const swipeConfidenceThreshold = 10000;
const swipePower = (offset: number, velocity: number) => {
  return Math.abs(offset) * velocity;
};

const FlashcardView: React.FC<FlashcardViewProps> = ({
  cards,
  deckId,
  onReview,
  onClose,
  isReviewing = false,
}) => {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isFlipped, setIsFlipped] = useState(false);
  const [reviewedCards, setReviewedCards] = useState<Set<string>>(new Set());
  const [direction, setDirection] = useState(0); // For enter/exit animations
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const currentCard = cards[currentIndex];
  const progress = cards.length > 0 ? ((reviewedCards.size) / cards.length) * 100 : 0;

  const handleFlip = useCallback(() => {
    setIsFlipped(prev => !prev);
  }, []);

  const processReview = useCallback(async (quality: 0 | 1 | 2 | 3 | 4 | 5, dir: number) => {
    if (!currentCard || isReviewing || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setReviewError(null);
    try {
      await onReview(deckId, currentCard.id, quality);
    
    setDirection(dir);
    setReviewedCards(prev => new Set(prev).add(currentCard.id));
    
    if (currentIndex < cards.length - 1) {
      setCurrentIndex(prev => prev + 1);
      setIsFlipped(false);
    }
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : 'Could not save your review. Try again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [currentCard, currentIndex, cards.length, deckId, onReview, isReviewing]);


  const handleRestart = useCallback(() => {
    setCurrentIndex(0);
    setIsFlipped(false);
    setDirection(0);
    setReviewedCards(new Set());
  }, []);

  if (cards.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-center p-4">
        <div className="text-muted-foreground mb-4">
          <ZapIcon aria-hidden="true" className="h-12 w-12 mx-auto" />
        </div>
        <h3 className="text-lg font-medium text-foreground mb-2">No cards to review</h3>
        <p className="text-sm text-muted-foreground mb-4">
          All caught up! Generate more cards or come back later.
        </p>
        <Button variant="outline" onClick={onClose}>
          Go Back
        </Button>
      </div>
    );
  }

  const isSessionComplete = reviewedCards.size === cards.length;

  if (isSessionComplete) {
    return (
      <motion.div 
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        className="flex flex-col items-center justify-center h-64 text-center p-4"
      >
        <motion.div 
          animate={{ rotate: [0, -10, 10, -10, 10, 0] }}
          transition={{ duration: 0.5, delay: 0.2 }}
          className="text-green-500 dark:text-green-400 mb-4"
        >
          <ThumbsUpIcon aria-hidden="true" className="h-12 w-12 mx-auto" />
        </motion.div>
        <h3 className="text-lg font-medium text-foreground mb-2">Session Complete!</h3>
        <p className="text-sm text-muted-foreground mb-4">
          You reviewed {cards.length} card{cards.length !== 1 ? 's' : ''}.
        </p>
        <div className="flex gap-2">
          <Button variant="outline" onClick={handleRestart}>
            <RefreshCwIcon aria-hidden="true" className="h-4 w-4 mr-2" />
            Review Again
          </Button>
          <Button onClick={onClose}>
            Done
          </Button>
        </div>
      </motion.div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="mb-4 shrink-0">
        <div className="flex items-center justify-between mb-2">
          <span className="text-sm text-muted-foreground">
            Card {currentIndex + 1} of {cards.length}
          </span>
          <span className="text-sm text-muted-foreground delay-150 transition-all">
            {reviewedCards.size} reviewed
          </span>
        </div>
        <Progress value={progress} className="h-2 transition-all duration-500 ease-out" />
        {reviewError && <p role="alert" className="mt-2 text-sm text-destructive">{reviewError}</p>}
        {saving && <p role="status" className="mt-2 text-sm text-muted-foreground">Saving review…</p>}
      </div>

      <div className="relative mt-2 mb-4 flex min-h-[300px] flex-1 items-center justify-center rounded-xl perspective-1000">
        <AnimatePresence initial={false} mode="popLayout" custom={direction}>
          <motion.div
            key={currentIndex}
            custom={direction}
            initial={{ opacity: 0, x: direction > 0 ? 200 : -200, rotate: direction > 0 ? 15 : -15 }}
            animate={{ opacity: 1, x: 0, rotate: 0 }}
            exit={{ opacity: 0, scale: 0.8, x: direction > 0 ? 300 : -300, rotate: direction > 0 ? 20 : -20 }}
            transition={{ type: "spring", stiffness: 300, damping: 25 }}
            drag={isFlipped ? "x" : false}
            dragConstraints={{ left: 0, right: 0 }}
            dragElastic={0.6}
            onDragEnd={(_e, { offset, velocity }) => {
              const swipe = swipePower(offset.x, velocity.x);
              if (swipe < -swipeConfidenceThreshold) {
                processReview(0, -1);
              } else if (swipe > swipeConfidenceThreshold) {
                processReview(5, 1);
              }
            }}
            whileDrag={{ scale: 1.05, cursor: "grabbing" }}
            className="absolute h-full max-h-[360px] min-h-[280px] w-full max-w-sm cursor-pointer"
            onClick={!isFlipped ? handleFlip : undefined}
            role={!isFlipped ? "button" : undefined}
            tabIndex={!isFlipped ? 0 : undefined}
            aria-label={!isFlipped ? "Reveal answer" : undefined}
            onKeyDown={!isFlipped ? (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                handleFlip();
              }
            } : undefined}
          >
            <motion.div
              className="w-full h-full relative"
              animate={{ rotateY: isFlipped ? 180 : 0 }}
              transition={{ duration: 0.6, type: "spring", stiffness: 260, damping: 20 }}
              style={{ transformStyle: 'preserve-3d' }}
            >
              {/* Front Card */}
              <Card
                className={cn(
                  "absolute inset-0 p-6 flex flex-col items-center justify-between shadow-xl w-full h-full",
                  "bg-card border-2 border-blue-200/50 dark:border-blue-800/50 hover:border-blue-400 transition-colors"
                )}
                style={{ backfaceVisibility: 'hidden' }}
              >
                <div className="text-xs text-blue-600 dark:text-blue-400 uppercase tracking-widest mb-2 font-bold shrink-0">
                  Question
                </div>
                <div className="flex-1 w-full overflow-y-auto flex items-center justify-center my-2 custom-scrollbar">
                  <p className="text-xl text-center text-foreground font-medium selection:bg-blue-200/50 leading-relaxed px-2">
                    {currentCard?.front}
                  </p>
                </div>
                <div className="mt-2 text-xs font-semibold text-muted-foreground/50 uppercase tracking-widest shrink-0">
                  Tap to reveal
                </div>
              </Card>

              {/* Back Card */}
              <Card
                className={cn(
                  "absolute inset-0 p-6 flex flex-col items-center justify-between shadow-xl w-full h-full",
                  "bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-blue-950/40 dark:to-indigo-950/40 border-2 border-blue-200/50 dark:border-blue-800/50"
                )}
                style={{ 
                  backfaceVisibility: 'hidden',
                  transform: 'rotateY(180deg)'
                }}
              >
                <div className="text-xs text-blue-600 dark:text-blue-400 uppercase tracking-widest mb-2 font-bold shrink-0">
                  Answer
                </div>
                <div className="flex-1 w-full overflow-y-auto flex items-center justify-center my-2 custom-scrollbar">
                  <p className="text-xl text-center text-foreground font-medium leading-relaxed px-2">
                    {currentCard?.back}
                  </p>
                </div>
                <div className="mt-2 text-xs text-muted-foreground/60 tracking-wider shrink-0 text-center">
                  <span className="opacity-70 dark:text-white">Swipe left for Again, right for Easy</span>
                </div>
              </Card>
            </motion.div>
          </motion.div>
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {isFlipped && (
          <motion.div 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 10 }}
            className="z-10 shrink-0 bg-background/90 pt-3 pb-1 backdrop-blur-sm"
          >
           <p className="text-xs font-medium text-muted-foreground uppercase tracking-widest text-center mb-4">
              Rate your recall
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Button 
                variant="outline" 
                size="sm"
                className="h-12 border-red-200 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/50 text-red-700 dark:text-red-400 transition-all font-bold group"
                onClick={() => processReview(0, -1)}
                disabled={isReviewing || saving}
              >
                <ThumbsDownIcon aria-hidden="true" size="1em" className="mr-2 group-hover:-translate-x-1 transition-transform" />
                Again
              </Button>
              <Button 
                variant="outline" 
                size="sm"
                className="h-12 border-orange-200 dark:border-orange-900 hover:bg-orange-50 dark:hover:bg-orange-950/50 text-orange-700 dark:text-orange-400 transition-all font-semibold"
                onClick={() => processReview(2, -1)}
                disabled={isReviewing || saving}
              >
                Hard
              </Button>
              <Button 
                variant="outline" 
                size="sm"
                className="h-12 border-blue-200 dark:border-blue-900 hover:bg-blue-50 dark:hover:bg-blue-950/50 text-blue-700 dark:text-blue-400 transition-all font-semibold"
                onClick={() => processReview(3, 1)}
                disabled={isReviewing || saving}
              >
                Good
              </Button>
              <Button 
                variant="outline" 
                size="sm"
                className="h-12 border-green-200 dark:border-green-900 hover:bg-green-50 dark:hover:bg-green-950/50 text-green-700 dark:text-green-400 transition-all font-bold group"
                onClick={() => processReview(5, 1)}
                disabled={isReviewing || saving}
              >
                <ThumbsUpIcon aria-hidden="true" size="1em" className="mr-2 group-hover:translate-x-1 transition-transform" />
                Easy
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default FlashcardView;
