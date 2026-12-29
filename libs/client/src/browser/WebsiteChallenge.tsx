import { useRef } from "react";
import { browser, type Challenge } from "./client";

export function WebsiteChallenge({
  request,
  onError,
}: {
  request: Challenge;
  onError: (error: unknown) => void;
}) {
  const user = useRef<HTMLInputElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const { tab, challenge, certificate, origin } = request;
  function reply(accept: boolean) {
    const result = browser.request({
      type: "answerChallenge",
      id: tab,
      challenge,
      accept,
      username: accept ? (user.current?.value ?? "") : "",
      password: accept ? (secret.current?.value ?? "") : "",
    });
    if (secret.current) secret.current.value = "";
    void result.catch(onError);
  }
  const title = certificate ? "Untrusted local certificate" : "Sign in to website";
  return (
    <section
      className="bp-dialog"
      role="dialog"
      aria-label={title}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          reply(false);
        } else if (
          !certificate &&
          event.key === "Enter" &&
          event.target instanceof HTMLInputElement
        ) {
          event.preventDefault();
          reply(true);
        }
      }}
    >
      <strong>{title}</strong>
      <bdi className="bp-dialog-site">{origin}</bdi>
      {certificate ? (
        <p>
          Only continue if you recognize this local service. Its identity could not be verified.
          Other tabs can reuse this connection until it closes.
        </p>
      ) : (
        <>
          <p>
            Other viewers can see the signed-in page.{" "}
            {origin.startsWith("http:") && "This local connection is unencrypted."}
          </p>
          <input
            ref={user}
            aria-label="Website username"
            placeholder="Username"
            autoComplete="off"
            autoFocus
            maxLength={1024}
          />
          <input
            ref={secret}
            aria-label="Website password"
            placeholder="Password"
            type="password"
            autoComplete="off"
            maxLength={4096}
          />
        </>
      )}
      <div className="bp-dialog-actions">
        <button className="bp-render" autoFocus={certificate} onClick={() => reply(false)}>
          Cancel
        </button>
        <button className="bp-render" onClick={() => reply(true)}>
          {certificate ? "Allow connection" : "Sign in"}
        </button>
      </div>
    </section>
  );
}
