#!/bin/zsh

cd -- "${0:A:h}" || exit 1

if ! command -v npm >/dev/null 2>&1; then
  nvm_script="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
  if [[ -s "$nvm_script" ]]; then
    source "$nvm_script"
  fi
fi

if ! command -v npm >/dev/null 2>&1; then
  print -u2 'Не найден npm. Установите Node.js и снова откройте этот файл.'
  exit 1
fi

if [[ ! -x node_modules/.bin/vite ]]; then
  npm ci || exit 1
fi

exec npm run dev -- --open
