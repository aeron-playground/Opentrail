import { WarningCircleIcon } from "@phosphor-icons/react/WarningCircle";
import { formatBps } from "@repo/format";
import { SLIPPAGE_BPS } from "@repo/shared";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { amountText, localDecimalSign, parseAmount } from "./amount";

// A percent with 2 decimals, read as a whole number, is in basis points: "0.5" is 50.
const PERCENT_DECIMALS = 2;

/** How far the price may move before the trade fails, with a way to change it. */
export function SlippageField({ bps, onChange }: { bps: number; onChange: (bps: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const inputId = useId();
  const messageId = useId();
  const editing = draft !== null;

  // Edit leaves the page while editing, so the keyboard's place returns to it afterwards.
  useEffect(() => {
    if (wasEditing.current && !editing) {
      editButton.current?.focus();
    }
    wasEditing.current = editing;
  }, [editing]);

  function close() {
    setDraft(null);
    setRefused(false);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    const next = parseAmount(draft ?? "", PERCENT_DECIMALS, localDecimalSign());
    if (next === null || next < BigInt(SLIPPAGE_BPS.min) || next > BigInt(SLIPPAGE_BPS.max)) {
      setRefused(true);
      return;
    }
    onChange(Number(next));
    close();
  }

  if (!editing) {
    return (
      <span className="inline-flex items-center gap-2">
        {formatBps(bps)}
        <Button
          ref={editButton}
          variant="ghost"
          aria-label="Edit slippage"
          className="-my-3 -mr-2 px-2 underline underline-offset-2"
          onClick={() => setDraft(amountText(BigInt(bps), PERCENT_DECIMALS, localDecimalSign()))}
        >
          Edit
        </Button>
      </span>
    );
  }

  return (
    <form onSubmit={save} className="flex w-full flex-col gap-2 text-left">
      <label htmlFor={inputId} className="sr-only">
        Slippage in percent
      </label>
      <div className="flex gap-2">
        <Input
          id={inputId}
          name="slippage"
          // Edit was just pressed: the next thing typed belongs here.
          autoFocus
          inputMode="decimal"
          autoComplete="off"
          aria-invalid={refused}
          aria-describedby={messageId}
          className="min-w-0 flex-1 text-right tabular-nums"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" variant="secondary">
          Save
        </Button>
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
      </div>
      <p id={messageId} role="status" className="text-meta">
        {refused && (
          <span className="flex items-start gap-2">
            <WarningCircleIcon size={18} aria-hidden="true" className="mt-px shrink-0" />
            {`Choose between ${formatBps(SLIPPAGE_BPS.min)} and ${formatBps(SLIPPAGE_BPS.max)}.`}
          </span>
        )}
      </p>
    </form>
  );
}
