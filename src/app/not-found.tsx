import Link from "next/link";

export default function NotFound() {
  return (
    <section className="not-found hero">
      <h1>Page not found</h1>
      <p>Nothing is at this address. The target may have been removed, or the link may be wrong.</p>
      <Link href="/" className="button">
        Back to targets
      </Link>
    </section>
  );
}
