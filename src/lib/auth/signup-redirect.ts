// Supabase must allow this callback in Authentication → URL Configuration.
export function signupRedirectUrl(inviteToken: string | null): string {
  const callback = new URL("https://waba.weko.pro/auth/callback");
  const next = inviteToken
    ? `/join/${encodeURIComponent(inviteToken)}`
    : "/dashboard";
  callback.searchParams.set("next", next);
  return callback.href;
}
