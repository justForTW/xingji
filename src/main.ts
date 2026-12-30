import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import './styles/tokens.css'
import './styles/base.css'
import { installMotionOverride } from './lib/motion'

// v0.5.8：应用级动效开关优先于系统 reduced-motion（Windows 关闭「显示动画」时仍保留动效）
installMotionOverride()

createApp(App).use(createPinia()).use(router).mount('#app')