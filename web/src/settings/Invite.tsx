import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { CheckIcon, CopyIcon, Loader2Icon, MailIcon, Share2Icon, UserPlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errMsg } from "@/lib/api";
import { Problem } from "./bits";

const SUBJECT = "Come try my gh-board";
/* A mail link longer than this is cut or refused by some mail apps. */
const MAX_LINK = 1900;
const onlyHere = /^(localhost|127\.0\.0\.1|\[::1\]|.*\.localhost)$/.test(window.location.hostname);

/* The invite, in the owner's voice. login: the GitHub account they must use. choosesRepos: GitHub asks which repositories to share. */
export function inviteText({ name, login, address, choosesRepos }: { name: string; login: string; address: string; choosesRepos: boolean }) {
  const steps = [
    `Open ${address} and press "Continue with GitHub".${login ? ` Use your GitHub account ${login}.` : " You need a GitHub account."}`,
    choosesRepos ? `When GitHub asks which repos to share, choose "Only select repositories" and pick one. A small or test repo is best.` : "GitHub asks you to let the board use your repositories.",
    "To chat, add your own AI key in Settings (Anthropic, OpenAI or Google Gemini). The AI company bills you for what you use.",
    "Ask it something about your repo.",
  ];
  return `Hi${name ? ` ${name}` : ""},

I'd like you to try gh-board. You chat about what you want to build, and it turns that into a plan and tasks on GitHub.

${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}

You get your own private space. What it stores: ${address}/privacy

Tell me what you think!`;
}

/* Settings > Users: write an invite, then send it yourself. With a GitHub username the person is also put on the list.
   needsLogin: only people on the list can sign in, so an invite without a username would lead nowhere. */
export function Invite({ choosesRepos, needsLogin, again, disabled, onClose, add }: {
  choosesRepos: boolean; needsLogin: boolean; again: string; disabled: boolean; onClose: () => void;
  add: (login: string) => Promise<{ login: string; already: boolean }>;
}) {
  const id = useId();
  const address = window.location.origin;
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [login, setLogin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [made, setMade] = useState<{ login: string; already: boolean } | null>(null);
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);

  const write = (who: { login: string; already: boolean }, called: string) => { setMade(who); setText(inviteText({ name: called, login: who.login, address, choosesRepos })); setCopied(false); setError(""); };
  // "Show invite" on someone already on the list: straight to the message.
  useEffect(() => { if (again) { setOpen(true); setName(""); write({ login: again, already: true }, ""); } }, [again]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (open && !made) first.current?.focus(); }, [open, made]);
  useEffect(() => { if (made) { box.current?.focus({ preventScroll: true }); box.current?.scrollIntoView({ block: "nearest" }); } }, [made]);

  const close = () => { setOpen(false); setMade(null); setName(""); setLogin(""); setText(""); setError(""); setCopied(false); onClose(); requestAnimationFrame(() => opener.current?.focus()); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    try { write(login.trim() ? await add(login.trim()) : { login: "", already: false }, name.trim()); } catch (e) { setError(errMsg(e)); }
    setBusy(false);
  };
  const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied(true); setError(""); } catch { setError("Could not copy. Select the message and copy it yourself."); } };
  const share = async () => { try { await navigator.share({ title: SUBJECT, text }); } catch (e) { if ((e as Error)?.name !== "AbortError") setError("Could not open the share menu. Copy the message instead."); } };
  const enc = encodeURIComponent;
  const mail = `mailto:?subject=${enc(SUBJECT)}&body=${enc(text.replace(/\r?\n/g, "\r\n"))}`;
  const gmail = `https://mail.google.com/mail/?view=cm&fs=1&su=${enc(SUBJECT)}&body=${enc(text)}`;
  const long = mail.length > MAX_LINK;

  if (!open) return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Button ref={opener} type="button" disabled={disabled} className="max-md:min-h-11" onClick={() => setOpen(true)}><UserPlusIcon />Invite someone</Button>
      <p className="min-w-0 flex-1 basis-56 text-[12.5px] leading-relaxed text-muted-foreground">The board writes the message, and you send it.</p>
    </div>
  );
  if (!made) return (
    <form className="flex flex-col gap-3 rounded-xl border p-3" onSubmit={submit} aria-label="Invite someone">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-name`} className="text-[13px]">Their name</Label>
          <Input ref={first} id={`${id}-name`} autoComplete="off" maxLength={60} placeholder="Sam" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-login`} className="text-[13px]">GitHub username{!needsLogin && <span className="font-normal text-muted-foreground"> (optional)</span>}</Label>
          <Input id={`${id}-login`} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={80} placeholder="octocat" required={needsLogin} aria-describedby={`${id}-how`} value={login} onChange={(e) => setLogin(e.target.value)} />
        </div>
      </div>
      <p id={`${id}-how`} className="text-[12.5px] leading-relaxed text-muted-foreground">{needsLogin ? "Only people you add can sign in, so the username is needed. It puts them on your list." : "With a username they show as invited on your list until they sign in. Without one they can still join."}</p>
      {error && <Problem text={error} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={disabled || busy || (needsLogin && !login.trim())} className="max-md:min-h-11">{busy && <Loader2Icon className="animate-spin motion-reduce:animate-none" />}Write the invite</Button>
        <Button type="button" variant="ghost" disabled={busy} className="max-md:min-h-11" onClick={close}>Cancel</Button>
      </div>
    </form>
  );
  return (
    <div ref={box} tabIndex={-1} role="group" aria-label="Your invite" className="flex flex-col gap-2.5 rounded-xl border p-3 outline-none">
      <p className="text-[13px] leading-relaxed [overflow-wrap:anywhere]"><b className="font-medium">{made.login && !made.already ? `${made.login} is on your list.` : "Your invite is ready."}</b> Nothing has been sent yet. Change the words if you like, then send it.</p>
      {onlyHere && <p role="status" className="rounded-lg bg-muted/70 px-3 py-2 text-[13px] leading-relaxed">The address in this message only works on this computer. To invite someone, open the board at its public address first.</p>}
      <Label htmlFor={`${id}-text`} className="sr-only">Message</Label>
      <Textarea id={`${id}-text`} rows={10} maxLength={4000} className="max-h-72 text-[13px] leading-relaxed md:text-[13px]" value={text} onChange={(e) => { setText(e.target.value); setCopied(false); }} />
      {error && <Problem text={error} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" className="max-md:min-h-11" onClick={copy}>{copied ? <CheckIcon /> : <CopyIcon />}{copied ? "Copied" : "Copy"}</Button>
        {!long && <Button asChild variant="outline" className="max-md:min-h-11"><a href={gmail} target="_blank" rel="noopener noreferrer"><MailIcon />Gmail</a></Button>}
        {!long && <Button asChild variant="outline" className="max-md:min-h-11"><a href={mail}><MailIcon />Mail app</a></Button>}
        {typeof navigator.share === "function" && <Button type="button" variant="outline" className="max-md:min-h-11" onClick={share}><Share2Icon />Share</Button>}
        <Button type="button" variant="ghost" className="max-md:min-h-11" onClick={close}>Done</Button>
        <span role="status" className="sr-only">{copied ? "Message copied" : ""}</span>
      </div>
      {long && <p className="text-[12.5px] leading-relaxed text-muted-foreground">This message is too long to open in an email by itself. Copy it instead.</p>}
    </div>
  );
}
