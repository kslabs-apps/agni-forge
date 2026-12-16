# Agni Forge shell integration (fish), loaded with --init-command after the user's config.
if not set -q KSF_INTEGRATED; and status is-interactive
  set -g KSF_INTEGRATED 1
  if functions -q fish_prompt; and not functions -q __ksf_orig_fish_prompt
    functions -c fish_prompt __ksf_orig_fish_prompt
    function fish_prompt
      __ksf_orig_fish_prompt
      printf '\e]133;B\a'
    end
  end
  function __ksf_prompt --on-event fish_prompt
    printf '\e]7;file://%s%s\a' (hostname) "$PWD"
    printf '\e]133;A\a'
  end
  function __ksf_preexec --on-event fish_preexec
    set -l cmd (string replace -a -r '[\x00-\x1f]' ' ' -- "$argv[1]")
    printf '\e]633;E;%s\a' "$cmd"
    printf '\e]133;C\a'
  end
  function __ksf_postexec --on-event fish_postexec
    printf '\e]133;D;%s\a' $status
  end
end
