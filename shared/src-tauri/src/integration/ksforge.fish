# Agni Forge shell integration (fish), loaded with --init-command after the user's config.
if set -q KSF_NONCE
  set -gu _ksf_nonce "$KSF_NONCE"
  set -e KSF_NONCE
end
if not set -q KSF_INTEGRATED; and status is-interactive
  set -g KSF_INTEGRATED 1
  if functions -q fish_prompt; and not functions -q __ksf_orig_fish_prompt
    functions -c fish_prompt __ksf_orig_fish_prompt
    function fish_prompt
      __ksf_orig_fish_prompt
      printf '\e]133;B;ksf=%s\a' "$_ksf_nonce"
    end
  end
  function __ksf_prompt --on-event fish_prompt
    printf '\e]7;file://%s%s\a' (hostname) "$PWD"
    printf '\e]133;A;ksf=%s\a' "$_ksf_nonce"
  end
  function __ksf_preexec --on-event fish_preexec
    set -l cmd (string replace -a -r '[\x00-\x1f]' ' ' -- "$argv[1]")
    printf '\e]633;E;ksf=%s;%s\a' "$_ksf_nonce" "$cmd"
    printf '\e]133;C;ksf=%s\a' "$_ksf_nonce"
  end
  function __ksf_postexec --on-event fish_postexec
    printf '\e]133;D;%s;ksf=%s\a' $status "$_ksf_nonce"
  end
end
