import Link from "next/link";

export default function NotFound() {
  return (
    <section className="not-found hero">
      <h1>Page not found</h1>
      <p>
        Nothing is stored at this address. Targets live under their own id, and a component page
        needs a target that still exists.
      </p>
      <Link href="/" className="button">
        Back to targets
      </Link>
    </section>
  );
}
