// src/components/fm/ContractTermsEditor.tsx
// The owner sets the maintenance contract's money rules here: the monthly cap
// on MINOR spend (major spend is always outside it), and when the "approaching
// the cap" warning starts. The two category names it once held are gone
// (fmTypes: they read like a choice and were not one). Stored in the shared config
// (`fmContract`), so every device follows. The currency is not set here: it
// is Home Assistant's own (Settings → System → General).

import InfoTip from "@/components/common/InfoTip";
import { useState } from "react";
import { Settings2, Trash2 } from "lucide-react";
import { useConfig } from "@/config/ConfigContext";
import { parseAmount } from "@/fm/fmEngine";
import { useFmTerms } from "@/fm/useFmTerms";
import { validWarnPercent, WARN_DEFAULT_PERCENT } from "@/fm/fmTypes";
import { formatMoney } from "@/utils/money";
import FormActions from "./FormActions";
import FmForm from "./FmForm";
import Button from "@/components/common/Button";

export default function ContractTermsEditor() {
  const { config, update } = useConfig();
  const terms = useFmTerms();
  const [open, setOpen] = useState(false);
  const stored = config.fmContract;
  const [cap, setCap] = useState("");
  const [warnAt, setWarnAt] = useState("");

  const start = () => {
    setCap(stored.monthlyCap > 0 ? String(stored.monthlyCap) : "");
    setWarnAt(stored.warnAtPercent > 0 ? String(stored.warnAtPercent) : "");
    setOpen(true);
  };
  const save = () => {
    update({
      fmContract: {
        monthlyCap: parseAmount(cap),
        // 0 = "not set": fmTerms reads it as the default (validWarnPercent).
        warnAtPercent: validWarnPercent(warnAt) ?? 0,
      },
    });
    setOpen(false);
  };

  if (!open) {
    return (
      // ⚠️ THE BUTTON SAYS ITS NAME, THE CAP STANDS BESIDE IT (UI scan, 2026-12-23): both were inside the one pill, and
      // on a phone each broke over two lines, side by side, in a pill twice the height of every other button.
      <div className="fm-terms-line">
        <Button icon={<Settings2 size={16} />} onClick={start}>Spend Parameters</Button>
        <span className="muted">
          {terms.monthlyCap > 0
            ? `Minor spend cap: ${formatMoney(terms.monthlyCap, terms.currency)} per month`
            : "No Monthly Cap"}
        </span>
      </div>
    );
  }
  return (
    // its explanation is its (i), never a paragraph (owner, 2026-10-22)
    <FmForm onDiscard={() => setOpen(false)} title={<span className="with-tip">Spend Parameters
        <InfoTip label="Spend Parameters Information">
          Applies to all devices. {terms.currency
            ? <>Amounts are stated in {terms.currency}, the villa's currency.</>
            : <>No currency is defined for the villa; amounts are displayed without a currency.</>}
          {" "}Spend is recorded as Minor (routine work, included in the cap) or Major (larger work, always excluded from
          the cap).
        </InfoTip>
      </span>}>
      <div className="slider-pair">
        <label className="named-field">
          <span>Monthly Cap on Minor Spend{terms.currency ? ` (${terms.currency})` : ""}</span>
          <input value={cap} inputMode="numeric" onChange={(e) => setCap(e.target.value)} placeholder="No Cap" />
        </label>
        <label className="named-field">
          <span>Warning Threshold (% of Cap)</span>
          <input value={warnAt} inputMode="numeric" onChange={(e) => setWarnAt(e.target.value)} placeholder={String(WARN_DEFAULT_PERCENT)} />
        </label>
      </div>
      {/* removing a cap is one tap, then Save (owner, 2026-10-14: "how to delete a previously set cap?"); the button
          sits with Cancel and Save, drawn as they are (owner, 2026-10-14) */}
      <FormActions onCancel={() => setOpen(false)} onSave={save} saveLabel="Save"
        extra={cap.trim() !== "" && (
          <Button icon={<Trash2 size={16} aria-hidden />} onClick={() => setCap("")}> Remove Cap</Button>
        )} />
    </FmForm>
  );
}
