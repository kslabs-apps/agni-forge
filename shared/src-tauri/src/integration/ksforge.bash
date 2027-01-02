# Agni Forge shell integration (bash), loaded with --rcfile. Runs the user's own files first:
# the login files when bash was asked to be a login shell, else ~/.bashrc.
# Copy the per-PTY nonce into a non-exported variable and clear it from environ before user code runs.
if [[ -n "$KSF_NONCE" ]]; then
  _ksf_nonce="$KSF_NONCE"
  export -n _ksf_nonce 2>/dev/null || true
fi
unset KSF_NONCE
if [[ -n "$KSF_BASH_LOGIN" ]]; then
  unset KSF_BASH_LOGIN
  [[ -r /etc/profile ]] && . /etc/profile
  for _ksf_f in ~/.bash_profile ~/.bash_login ~/.profile; do
    if [[ -r "$_ksf_f" ]]; then . "$_ksf_f"; break; fi
  done
  unset _ksf_f
else
  [[ -r ~/.bashrc ]] && . ~/.bashrc
fi

if [[ -z "$KSF_INTEGRATED" && $- == *i* ]]; then
  KSF_INTEGRATED=1
  export -n _ksf_nonce 2>/dev/null || true
  _ksf_ran=0
  _ksf_at_prompt=0
  _ksf_status=0
  _ksf_begin() { _ksf_status=$?; _ksf_at_prompt=0; }
  _ksf_prompt() {
    [[ $_ksf_ran == 1 ]] && printf '\e]133;D;%s;ksf=%s\a' "$_ksf_status" "$_ksf_nonce"
    _ksf_ran=0
    printf '\e]7;file://%s%s\a' "$HOSTNAME" "$PWD"
    printf '\e]133;A;ksf=%s\a' "$_ksf_nonce"
    if [[ "$PS1" != *$'\e]133;B'* ]]; then
      PS1="${PS1}\[\e]133;B;ksf=${_ksf_nonce}\a\]"
    fi
    _ksf_at_prompt=1
    return "$_ksf_status"
  }
  # A DEBUG trap someone else set is left alone: then commands get no start mark.
  if [[ -z "$(trap -p DEBUG)" ]]; then
    _ksf_preexec() {
      [[ $_ksf_at_prompt == 1 && $BASH_COMMAND != _ksf_begin* ]] || return 0
      _ksf_at_prompt=0
      _ksf_ran=1
      local _ksf_c="${BASH_COMMAND//$'\n'/ }"
      _ksf_c="${_ksf_c//$'\r'/ }"
      _ksf_c="${_ksf_c//$'\t'/ }"
      _ksf_c="${_ksf_c//$'\a'/ }"
      _ksf_c="${_ksf_c//$'\e'/ }"
      printf '\e]633;E;ksf=%s;%s\a' "$_ksf_nonce" "$_ksf_c"
      printf '\e]133;C;ksf=%s\a' "$_ksf_nonce"
    }
    trap '_ksf_preexec' DEBUG
  fi
  PROMPT_COMMAND="_ksf_begin;${PROMPT_COMMAND:+$PROMPT_COMMAND;}_ksf_prompt"
fi
