import { formatDisplayTitle } from '@/lib/utils/displayTitle';

export type ChatEvidenceScopeValue = 'all' | 'active';

interface ChatEvidenceScopeProps {
  value: ChatEvidenceScopeValue;
  onChange: (value: ChatEvidenceScopeValue) => void;
  activeSourceTitle?: string | null;
  activeSourceUsable: boolean;
}

const ChatEvidenceScope = ({
  value,
  onChange,
  activeSourceTitle,
  activeSourceUsable,
}: ChatEvidenceScopeProps) => (
  <label className="flex min-w-0 items-center justify-end">
    <span className="sr-only">Evidence</span>
    <select
      aria-label="Chat evidence scope"
      value={value}
      onChange={(event) => onChange(event.target.value as ChatEvidenceScopeValue)}
      className="min-h-11 min-w-0 flex-1 rounded-xl border border-transparent bg-muted/60 px-2 max-[360px]:px-1 max-sm:text-ellipsis text-sm font-medium text-foreground transition-colors hover:border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <option value="all">All ready sources</option>
      <option value="active" disabled={!activeSourceUsable}>
        {activeSourceUsable && activeSourceTitle
          ? `Current: ${formatDisplayTitle(activeSourceTitle, 'Current source')}`
          : 'Open a ready source first'}
      </option>
    </select>
  </label>
);

export default ChatEvidenceScope;
