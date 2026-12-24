import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ColorPicker } from './picker/ColorPicker'
import { App } from './App'
import { language } from './i18n'
import './styles.css'

document.documentElement.lang = language

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ColorPicker><App /></ColorPicker>
  </StrictMode>,
)
