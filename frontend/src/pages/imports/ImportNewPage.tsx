import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, ArrowRight, Check, Download, FileSpreadsheet, Upload, X } from "lucide-react";
import { Badge, Button, Field, Select, TextInput } from "../../components/ui";
import { api } from "../../lib/api";
import { useTitle } from "../../lib/hooks";
import { useAuth } from "../../lib/auth";
import { useMeta } from "../../lib/meta";
import { useToast } from "../../lib/toast";
import { formatDateTime } from "../../lib/format";

type ObjectType = "contact" | "company";
type TargetField = { key: string; label: string; required?: boolean };

const CONTACT_TARGETS: TargetField[] = [
  { key: "firstName", label: "First name", required: true },
  { key: "lastName", label: "Last name", required: true },
  { key: "email", label: "Email address", required: true },
  { key: "phone", label: "Phone number" },
  { key: "title", label: "Job title" },
  { key: "city", label: "City" },
  { key: "state", label: "State" },
  { key: "address", label: "Street address" },
  { key: "companyName", label: "Primary company" },
  { key: "lifecycleStage", label: "Lifecycle stage" },
  { key: "leadStatus", label: "Lead status" },
  { key: "isHomeowner", label: "Homeowner (true/false)" },
];

const COMPANY_TARGETS: TargetField[] = [
  { key: "name", label: "Company name", required: true },
  { key: "domain", label: "Website / domain" },
  { key: "phone", label: "Phone number" },
  { key: "industry", label: "Industry" },
  { key: "city", label: "City" },
  { key: "employeeCount", label: "Employees" },
];

const CONTACT_ALIASES: Record<string, string[]> = {
  firstName: ["firstname", "first", "givenname", "first name"],
  lastName: ["lastname", "last", "surname", "familyname", "last name"],
  email: ["email", "emailaddress", "e-mail", "workemail", "email address"],
  phone: ["phone", "phonenumber", "telephone", "mobile", "cell", "phone number"],
  title: ["title", "jobtitle", "role", "position"],
  city: ["city", "town"],
  state: ["state", "province", "region"],
  address: ["address", "street", "streetaddress", "mailingaddress"],
  companyName: ["company", "companyname", "organization", "account"],
  lifecycleStage: ["lifecyclestage", "lifecycle", "lifecycle stage"],
  leadStatus: ["leadstatus", "status", "lead status"],
  isHomeowner: ["ishomeowner", "homeowner"],
};

const COMPANY_ALIASES: Record<string, string[]> = {
  name: ["name", "companyname", "company", "organization"],
  domain: ["domain", "website", "url", "web", "site"],
  phone: ["phone", "phonenumber", "telephone", "phone number"],
  industry: ["industry", "sector", "vertical"],
  city: ["city", "town"],
  employeeCount: ["employees", "employeecount", "headcount", "size"],
};

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

function autoMatch(header: string, targets: TargetField[], aliases: Record<string, string[]>): string {
  const normalized = normalize(header);
  for (const target of targets) {
    if (normalize(target.key) === normalized || normalize(target.label) === normalized) return target.key;
    if ((aliases[target.key] ?? []).some((alias) => normalize(alias) === normalized)) return target.key;
  }
  return "";
}

/** Small CSV parser supporting quoted fields, escaped quotes and embedded newlines. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const clean = text.replace(/^\uFEFF/, "");
  for (let index = 0; index < clean.length; index += 1) {
    const char = clean[index];
    if (inQuotes) {
      if (char === '"') {
        if (clean[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim() !== ""));
}

type ImportResult = {
  id: string;
  name: string;
  status: string;
  objectType: string;
  newRecords: number;
  updatedRecords: number;
  errors: number;
  createdAt: string;
  rowErrors: { id: string; rowNumber: number; message: string; raw: string | null }[];
};

function statusTone(status: string): "success" | "warning" | "danger" | "neutral" {
  if (status === "Complete") return "success";
  if (status === "Completed with errors") return "warning";
  if (status === "Failed") return "danger";
  return "neutral";
}

export default function ImportNewPage() {
  useTitle("New import");
  const toast = useToast();
  const { user } = useAuth();
  const { meta } = useMeta();
  const fileInput = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState(1);
  const [objectType, setObjectType] = useState<ObjectType>("contact");
  const [fileName, setFileName] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [dataRows, setDataRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [stepError, setStepError] = useState<string | null>(null);
  const [importName, setImportName] = useState("");
  const [mode, setMode] = useState<"create" | "update">("create");
  const [ownerId, setOwnerId] = useState(user?.id ?? "");
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  const targets = objectType === "contact" ? CONTACT_TARGETS : COMPANY_TARGETS;
  const aliases = objectType === "contact" ? CONTACT_ALIASES : COMPANY_ALIASES;

  useEffect(() => {
    if (headers.length) {
      setMapping(headers.map((header) => autoMatch(header, targets, aliases)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [objectType, headers]);

  useEffect(() => {
    if (!ownerId && meta.users.length) setOwnerId(meta.users[0].id);
  }, [meta.users, ownerId]);

  const mappedCount = useMemo(() => mapping.filter(Boolean).length, [mapping]);

  const previewFor = (index: number) =>
    dataRows
      .slice(0, 3)
      .map((cells) => cells[index] ?? "")
      .filter(Boolean)
      .join(" · ") || "--";

  const resetFile = () => {
    setFileName("");
    setHeaders([]);
    setDataRows([]);
    setMapping([]);
    setUploadError(null);
    setImportName("");
    if (fileInput.current) fileInput.current.value = "";
  };

  const readFile = async (file: File) => {
    setUploadError(null);
    if (!/\.csv$/i.test(file.name)) {
      setUploadError("Choose a .csv file. Other file types are not supported.");
      return;
    }
    try {
      const text = await file.text();
      const parsed = parseCsv(text);
      if (parsed.length < 2) {
        setUploadError("The CSV needs a header row and at least one data row.");
        return;
      }
      const headerRow = parsed[0].map((header) => header.trim());
      if (headerRow.every((header) => !header)) {
        setUploadError("The header row is empty.");
        return;
      }
      const width = headerRow.length;
      const rows = parsed.slice(1).map((cells) => {
        const copy = [...cells];
        while (copy.length < width) copy.push("");
        return copy.slice(0, width);
      });
      setFileName(file.name);
      setHeaders(headerRow);
      setDataRows(rows);
      setMapping(headerRow.map((header) => autoMatch(header, targets, aliases)));
      setImportName(file.name.replace(/\.csv$/i, "").slice(0, 120));
      setStepError(null);
    } catch {
      setUploadError("That file could not be read. Check that it is a valid CSV.");
    }
  };

  const goToMap = () => {
    if (!headers.length || !dataRows.length) {
      setStepError("Upload a CSV with at least one data row before continuing.");
      return;
    }
    setStepError(null);
    setStep(2);
  };

  const goToDetails = () => {
    const missing = targets.filter((target) => target.required && !mapping.includes(target.key));
    if (missing.length) {
      setStepError(`Map the required column${missing.length > 1 ? "s" : ""}: ${missing.map((item) => item.label).join(", ")}.`);
      return;
    }
    setStepError(null);
    setStep(3);
  };

  const submit = async () => {
    setSubmitError(null);
    if (!consent) {
      setSubmitError("Confirm that you have consent to import these records.");
      return;
    }
    if (!importName.trim()) {
      setSubmitError("Give this import a name.");
      return;
    }
    const mappedEntries = headers
      .map((header, index) => ({ header, index, target: mapping[index] }))
      .filter((entry) => Boolean(entry.target));
    const rows = dataRows
      .map((cells) => {
        const row: Record<string, string> = {};
        for (const entry of mappedEntries) row[entry.target] = (cells[entry.index] ?? "").trim();
        return row;
      })
      .filter((row) => Object.values(row).some((value) => value !== ""));
    if (!rows.length) {
      setSubmitError("There are no rows with mapped values to import.");
      return;
    }
    setSubmitting(true);
    try {
      const response = await api.post<{ import: ImportResult }>("/imports", {
        objectType,
        name: importName.trim(),
        mode,
        ownerId: ownerId || user?.id,
        consent: true,
        fileName: fileName || undefined,
        rows,
      });
      setResult(response.import);
      toast.success(`Import finished: ${response.import.newRecords} new, ${response.import.updatedRecords} updated.`);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "The import could not be completed.");
    } finally {
      setSubmitting(false);
    }
  };

  const resetAll = () => {
    setResult(null);
    setStep(1);
    resetFile();
    setConsent(false);
    setSubmitError(null);
  };

  if (result) {
    return (
      <div className="page">
        <div className="page-header">
          <div>
            <h1 className="page-title">Import complete</h1>
            <p className="page-subtitle">
              {result.name} · {formatDateTime(result.createdAt)}
            </p>
          </div>
          <div className="page-actions">
            <Link to="/import" className="btn btn-outline">
              View all imports
            </Link>
            <Button variant="primary" onClick={resetAll}>
              Import another file
            </Button>
          </div>
        </div>

        <div className="settings-card">
          <div className="inline wrap" style={{ gap: 8 }}>
            <Badge tone={statusTone(result.status)}>{result.status}</Badge>
            <Badge tone="outline">{result.objectType === "contact" ? "Contacts" : "Companies"}</Badge>
          </div>
          <div className="import-summary">
            <div className="import-stat">
              <strong>{result.newRecords}</strong>
              <span className="small muted">New records</span>
            </div>
            <div className="import-stat">
              <strong>{result.updatedRecords}</strong>
              <span className="small muted">Updated records</span>
            </div>
            <div className="import-stat">
              <strong>{result.errors}</strong>
              <span className="small muted">Row errors</span>
            </div>
          </div>

          <p className="small muted" style={{ marginTop: 12 }}>
            Successful records were saved to the database and now appear in the Contacts or Companies index. Import
            timeline entries were added to each accepted record.
          </p>

          <div style={{ marginTop: 18 }}>
            <h3 className="section-title" style={{ fontSize: 13, marginBottom: 8 }}>
              Row-level results
            </h3>
            {result.rowErrors.length ? (
              <div className="table-scroll" style={{ maxHeight: 320, overflowY: "auto" }}>
                <table className="mapping-table">
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Problem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.rowErrors.map((rowError) => (
                      <tr key={rowError.id}>
                        <td className="mono">{rowError.rowNumber}</td>
                        <td>{rowError.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="success-box">No row errors. Every record was accepted.</div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <Link to="/import" className="record-back">
            <ArrowLeft size={15} strokeWidth={1.75} /> Imports
          </Link>
          <h1 className="page-title">
            <Upload size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} /> New import
          </h1>
          <p className="page-subtitle">Upload a CSV, map its columns, then review before importing.</p>
        </div>
      </div>

      <div className="wizard-steps">
        {[
          { number: 1, label: "Upload CSV" },
          { number: 2, label: "Map columns" },
          { number: 3, label: "Details" },
        ].map((item) => (
          <div
            key={item.number}
            className={`wizard-step ${step === item.number ? "active" : ""} ${step > item.number ? "done" : ""}`}
          >
            <span className="step-number">{step > item.number ? <Check size={12} /> : item.number}</span>
            {item.label}
          </div>
        ))}
      </div>

      {step === 1 ? (
        <div className="settings-card">
          <h2 className="section-title">What are you importing?</h2>
          <div className="inline wrap" style={{ gap: 8, margin: "12px 0 18px" }}>
            <Button
              variant={objectType === "contact" ? "primary" : "outline"}
              onClick={() => setObjectType("contact")}
              icon={<FileSpreadsheet size={15} />}
            >
              Contacts
            </Button>
            <Button
              variant={objectType === "company" ? "primary" : "outline"}
              onClick={() => setObjectType("company")}
              icon={<FileSpreadsheet size={15} />}
            >
              Companies
            </Button>
            <span className="spacer" />
            <Button
              variant="ghost"
              size="sm"
              icon={<Download size={14} />}
              onClick={() =>
                void api.download(
                  `/imports/sample?object=${objectType}`,
                  `moonlight-${objectType}-sample.csv`,
                )
              }
            >
              Download sample CSV
            </Button>
          </div>

          <div
            className={`dropzone import-drop ${dragging ? "dragging" : ""}`}
            role="button"
            tabIndex={0}
            onClick={() => fileInput.current?.click()}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") fileInput.current?.click();
            }}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              const file = event.dataTransfer.files?.[0];
              if (file) void readFile(file);
            }}
          >
            <FileSpreadsheet size={30} strokeWidth={1.5} style={{ color: "var(--muted)" }} />
            <div className="strong">{fileName || "Drag and drop a CSV here"}</div>
            <div className="small muted">
              {fileName
                ? `${dataRows.length} data rows · ${headers.length} columns`
                : "or choose a file from your computer"}
            </div>
            {fileName ? (
              <Button
                variant="ghost"
                size="sm"
                icon={<X size={13} />}
                onClick={(event) => {
                  event.stopPropagation();
                  resetFile();
                }}
              >
                Remove file
              </Button>
            ) : (
              <Button variant="outline" size="sm" onClick={(event) => { event.stopPropagation(); fileInput.current?.click(); }}>
                Choose file
              </Button>
            )}
            <input
              ref={fileInput}
              type="file"
              accept=".csv,text/csv"
              style={{ display: "none" }}
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void readFile(file);
              }}
            />
          </div>

          {uploadError ? <div className="danger-box" style={{ marginTop: 12 }}>{uploadError}</div> : null}
          {stepError ? <div className="danger-box" style={{ marginTop: 12 }}>{stepError}</div> : null}

          {headers.length ? (
            <div style={{ marginTop: 18 }}>
              <h3 className="section-title" style={{ fontSize: 13, marginBottom: 8 }}>
                Preview
              </h3>
              <div className="table-scroll">
                <table className="mapping-table">
                  <thead>
                    <tr>
                      {headers.map((header, index) => (
                        <th key={`${header}-${index}`}>{header || "--"}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {dataRows.slice(0, 3).map((cells, rowIndex) => (
                      <tr key={rowIndex}>
                        {headers.map((_, index) => (
                          <td key={index} className="preview-values">
                            {cells[index] ?? ""}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          <div className="inline" style={{ gap: 8, marginTop: 20, justifyContent: "flex-end" }}>
            <Button variant="primary" icon={<ArrowRight size={15} />} onClick={goToMap}>
              Continue to mapping
            </Button>
          </div>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="settings-card">
          <div className="row-between" style={{ marginBottom: 12 }}>
            <div>
              <h2 className="section-title">Map CSV columns</h2>
              <p className="small muted">
                {fileName} · {dataRows.length} rows · {mappedCount} of {headers.length} columns mapped
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setMapping(headers.map((header) => autoMatch(header, targets, aliases)));
                setStepError(null);
              }}
            >
              Re-run auto matching
            </Button>
          </div>

          <div className="table-scroll">
            <table className="mapping-table">
              <thead>
                <tr>
                  <th>Source header</th>
                  <th>Preview values</th>
                  <th>Target property</th>
                </tr>
              </thead>
              <tbody>
                {headers.map((header, index) => (
                  <tr key={`${header}-${index}`}>
                    <td className="strong">{header || `Column ${index + 1}`}</td>
                    <td className="preview-values">{previewFor(index)}</td>
                    <td>
                      <Select
                        value={mapping[index] ?? ""}
                        aria-label={`Target property for ${header}`}
                        onChange={(event) =>
                          setMapping((current) =>
                            current.map((value, itemIndex) => (itemIndex === index ? event.target.value : value)),
                          )
                        }
                      >
                        <option value="">Don&apos;t import</option>
                        {targets.map((target) => (
                          <option key={target.key} value={target.key}>
                            {target.label}
                            {target.required ? " (required)" : ""}
                          </option>
                        ))}
                      </Select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="info-box" style={{ marginTop: 12 }}>
            {objectType === "contact"
              ? "First name, Last name and Email address are required. Email addresses must be valid and unique; duplicates are reported per row."
              : "Company name is required. Duplicate company names are reported per row in create-only mode."}
          </div>
          {stepError ? <div className="danger-box" style={{ marginTop: 12 }}>{stepError}</div> : null}

          <div className="inline" style={{ gap: 8, marginTop: 20, justifyContent: "flex-end" }}>
            <Button variant="outline" icon={<ArrowLeft size={15} />} onClick={() => setStep(1)}>
              Back
            </Button>
            <Button variant="primary" icon={<ArrowRight size={15} />} onClick={goToDetails}>
              Continue
            </Button>
          </div>
        </div>
      ) : null}

      {step === 3 ? (
        <div className="settings-card">
          <h2 className="section-title">Import details</h2>
          <p className="small muted" style={{ marginBottom: 16 }}>
            {dataRows.length} rows from {fileName || "your CSV"} will be imported as {objectType === "contact" ? "contacts" : "companies"}.
          </p>

          <div className="form-stack" style={{ maxWidth: 560 }}>
            <Field label="Import name" required>
              <TextInput value={importName} onChange={(event) => setImportName(event.target.value)} />
            </Field>
            <div className="form-grid">
              <Field label="Mode">
                <Select value={mode} onChange={(event) => setMode(event.target.value as "create" | "update")}>
                  <option value="create">Create only</option>
                  <option value="update">Create or update</option>
                </Select>
              </Field>
              <Field label="Owner" required>
                <Select value={ownerId} onChange={(event) => setOwnerId(event.target.value)}>
                  {meta.users.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>

            <label className="inline" style={{ gap: 10, alignItems: "flex-start", cursor: "pointer" }}>
              <input
                type="checkbox"
                className="checkbox"
                checked={consent}
                onChange={(event) => setConsent(event.target.checked)}
                style={{ marginTop: 2 }}
              />
              <span className="small">
                I have consent to import these records into Brightwave Solar&apos;s demo portal. I understand that this
                data is fictional, that emails are never sent, and that duplicate or invalid rows will be reported.
              </span>
            </label>

            <div className="info-box">
              Importing {mappedCount} mapped column{mappedCount === 1 ? "" : "s"}. Demo records use reserved .example
              email domains only. Supported objects are contacts and companies.
            </div>

            {submitError ? <div className="danger-box">{submitError}</div> : null}

            <div className="inline" style={{ gap: 8, justifyContent: "flex-end" }}>
              <Button variant="outline" onClick={() => setStep(2)}>
                Back
              </Button>
              <Button variant="primary" loading={submitting} disabled={!consent} onClick={() => void submit()}>
                Import {dataRows.length} rows
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
