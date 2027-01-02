# Agni Forge shell integration (zsh), loaded through ZDOTDIR. Runs the user's own file first.
if [[ -n "$KSF_NONCE" ]]; then
  typeset -g +x _ksf_nonce="$KSF_NONCE"
fi
unset KSF_NONCE
_ksf_zdotdir=$ZDOTDIR
ZDOTDIR=${KSF_USER_ZDOTDIR:-$HOME}
[[ -r "$ZDOTDIR/.zshenv" ]] && source "$ZDOTDIR/.zshenv"
KSF_USER_ZDOTDIR=$ZDOTDIR
ZDOTDIR=$_ksf_zdotdir
unset _ksf_zdotdir
