import Link from "next/link";
import { Header } from "@/components/Header";
import { ArrowIcon, LockIcon, ShieldIcon } from "@/components/Icons";

export default function HomePage() {
  return (
    <main>
      <Header />
      <section className="landing">
        <div className="sticker sticker-a" aria-hidden="true">🙈</div>
        <div className="sticker sticker-b" aria-hidden="true">✨</div>
        <div className="sticker sticker-c" aria-hidden="true">🔒</div>

        <p className="pill">100% in your browser</p>
        <h1>Hide the <span className="scribble">private</span> stuff.</h1>
        <p className="lead">What are we cleaning up today?</p>

        <div className="choice-grid">
          <Link href="/image" className="choice choice-image">
            <div className="choice-art" aria-hidden="true">
              <div className="mini-line w70" /><div className="mini-line w50" />
              <div className="mini-bar bar-1" /><div className="mini-bar bar-2" />
              <span className="choice-emoji">🖼️</span>
            </div>
            <h2>Image</h2>
            <p>Screenshots &amp; photos. PNG, JPG, JPEG.</p>
            <span className="choice-go">Let&apos;s go <ArrowIcon /></span>
          </Link>

          <Link href="/pdf" className="choice choice-pdf">
            <div className="choice-art" aria-hidden="true">
              <div className="mini-line w60" /><div className="mini-line w80" /><div className="mini-line w40" />
              <div className="mini-bar bar-1" /><div className="mini-bar bar-2" />
              <span className="choice-emoji">📄</span>
            </div>
            <h2>PDF &amp; Office</h2>
            <p>PDFs, Word and Excel files, with real text redaction.</p>
            <span className="choice-go">Let&apos;s go <ArrowIcon /></span>
          </Link>

          <Link href="/batch" className="choice choice-batch">
            <div className="choice-art" aria-hidden="true">
              <div className="mini-line w70" /><div className="mini-line w40" />
              <div className="mini-bar bar-1" /><div className="mini-bar bar-2" />
              <span className="choice-emoji">🗂️</span>
            </div>
            <h2>Batch</h2>
            <p>Many screenshots at once. Review them, download one ZIP.</p>
            <span className="choice-go">Let&apos;s go <ArrowIcon /></span>
          </Link>

          <Link href="/metadata" className="choice choice-metadata">
            <div className="choice-art" aria-hidden="true">
              <div className="mini-line w70" /><div className="mini-line w50" /><div className="mini-line w80" />
              <span className="choice-emoji">🧼</span>
            </div>
            <h2>Metadata</h2>
            <p>See what any file is hiding, then clean it. Images, PDF, Office.</p>
            <span className="choice-go">Let&apos;s go <ArrowIcon /></span>
          </Link>
        </div>

        <p className="privacy-line"><LockIcon /> No accounts. No uploads. Your files never leave this device.</p>
        <p className="metadata-note"><ShieldIcon /> Source metadata is removed from every export.</p>
      </section>
    </main>
  );
}
