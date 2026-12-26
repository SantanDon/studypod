/**
 * Global Podcast Generation Indicator
 * Shows a small floating indicator when podcast is generating in background
 */

import React, { useEffect, useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faMicrophone, faXmark, faCirclePlay, faCirclePause } from '@fortawesome/free-solid-svg-icons';
import { usePodcastGenerationStore } from '@/stores/podcastGenerationStore';
import { getStreamingTTSGenerator } from '@/lib/tts/streamingTTSGenerator';
import './PodcastGenerationIndicator.css';

const PodcastGenerationIndicator: React.FC = () => {
  // Use direct store access for the indicator (it's global, not notebook-specific)
  const isGenerating = usePodcastGenerationStore((state) => state.isGenerating);
  const progress = usePodcastGenerationStore((state) => state.progress);
  const canPlayPartial = usePodcastGenerationStore((state) => state.canPlayPartial);
  const partialAudioUrls = usePodcastGenerationStore((state) => state.partialAudioUrls);
  const cancelGeneration = usePodcastGenerationStore((state) => state.cancelGeneration);
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);

  useEffect(() => {
    if (!isGenerating) {
      setIsPreviewPlaying(false);
    }
  }, [isGenerating]);

  if (!isGenerating) return null;

  const handlePlayPartial = () => {
    const generator = getStreamingTTSGenerator();

    if (isPreviewPlaying || generator.isCurrentlyPlaying()) {
      generator.stopPlayback();
      setIsPreviewPlaying(false);
      return;
    }

    if (partialAudioUrls.length > 0) {
      generator.playAll(0, undefined, () => setIsPreviewPlaying(false));
      setIsPreviewPlaying(true);
    }
  };

  const handleCancelGeneration = () => {
    getStreamingTTSGenerator().stopPlayback();
    setIsPreviewPlaying(false);
    cancelGeneration();
  };

  return (
    <div className="podcast-generation-indicator">
      <div className="indicator-content">
        <div className="indicator-icon">
          <FontAwesomeIcon icon={faMicrophone} />
          <div className="indicator-pulse"></div>
        </div>
        
        <div className="indicator-info">
          <span className="indicator-title">{progress?.message?.startsWith('Downloading voices') ? 'Preparing voices' : 'Creating audio'}</span>
          <span className="indicator-progress">
            {progress?.message?.startsWith('Downloading voices')
              ? progress.message.replace('Downloading voices · ', '')
              : progress?.currentSegment
                ? `Part ${progress.currentSegment} of ${progress.totalSegments} · ${Math.round(progress.percentage)}%`
                : `${Math.round(progress?.percentage || 0)}% complete`}
          </span>
        </div>

        <div className="indicator-actions">
          {canPlayPartial && (
            <button 
              className="indicator-btn play"
              onClick={handlePlayPartial}
              title={isPreviewPlaying ? 'Pause available audio' : 'Play available audio'}
              aria-label={isPreviewPlaying ? 'Pause available audio' : 'Play available audio'}
            >
              <FontAwesomeIcon icon={isPreviewPlaying ? faCirclePause : faCirclePlay} />
            </button>
          )}
          <button 
            className="indicator-btn cancel"
            onClick={handleCancelGeneration}
            title="Cancel generation"
            aria-label="Cancel podcast generation"
          >
            <FontAwesomeIcon icon={faXmark} />
          </button>
        </div>
      </div>
      
      <div className="indicator-progress-bar">
        <div 
          className="indicator-progress-fill"
          style={{ width: `${progress?.percentage || 0}%` }}
        />
      </div>
    </div>
  );
};

export default PodcastGenerationIndicator;
