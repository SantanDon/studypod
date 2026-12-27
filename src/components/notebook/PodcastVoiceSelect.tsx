import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { KOKORO_VOICES } from '@/lib/tts/kokoroTTSProvider';

interface PodcastVoiceSelectProps {
  id: string;
  value: string;
  onValueChange: (value: string) => void;
  preferredGender: 'male' | 'female';
}

export default function PodcastVoiceSelect({ id, value, onValueChange, preferredGender }: PodcastVoiceSelectProps) {
  const voice = KOKORO_VOICES[value as keyof typeof KOKORO_VOICES];
  const groups = preferredGender === 'male' ? ['male', 'female'] : ['female', 'male'];
  return (
    <>
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger id={id} aria-describedby={`${id}-description`} className="lab-input audio-voice-select flex items-center justify-between text-left text-slate-100">
          <SelectValue placeholder="Select voice">{voice?.name.split(' (')[0]}</SelectValue>
        </SelectTrigger>
        <SelectContent className="bg-slate-900 border-slate-800 text-slate-100 max-h-[250px] overflow-y-auto z-[100]">
          {groups.map(gender => (
            <SelectGroup key={gender}>
              <SelectLabel className="text-slate-400">{gender === 'male' ? 'Male Voices' : 'Female Voices'}</SelectLabel>
              {Object.entries(KOKORO_VOICES).filter(([, item]) => item.gender === gender).map(([voiceId, item]) => (
                <SelectItem key={voiceId} value={voiceId} className="cursor-pointer hover:bg-slate-800 focus:bg-slate-800 text-slate-200">{item.name}</SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      <span id={`${id}-description`} className="sr-only">{voice?.name ?? 'Choose a narrator voice'}</span>
    </>
  );
}
