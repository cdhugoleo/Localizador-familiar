# Como gerar o APK do Segurança Familiar

A parte web do aplicativo já está integrada com a ponte nativa (`window.SegurancaFamiliarAndroid`), atualização de localização por GPS + Wi-Fi + rede móvel em segundo plano e o alarme de socorro contínuo (`public/socorro-alarme.wav`).

---

## Opção 1 (Mais rápida): Gerar o APK direto pelo GitHub Actions (sem Android Studio)

Este projeto já inclui o fluxo automático em `.github/workflows/build-apk.yml` e o script `scripts/prepare-android-apk.mjs`.

1. **Enviar este projeto para um repositório no seu GitHub**
   - No AI Studio, clique no ícone do GitHub (**Save to GitHub / Exportar para GitHub**) e crie um repositório (ex.: `seguranca-familiar`).
   - *(Se optar por baixar o ZIP e subir pelo navegador do GitHub, lembre-se de enviar também a pasta oculta `.github`.)*
2. **(Opcional) Mapa do Google dentro do APK**
   - No GitHub, abra seu repositório → **Settings → Secrets and variables → Actions → New repository secret**.
   - Crie o segredo `VITE_GOOGLE_MAPS_API_KEY` com sua chave do Google Maps (se não criar, o APK ainda compila normalmente, mas o mapa pode usar a cota padrão/limitada).
3. **Acompanhar e baixar o APK**
   - No seu repositório no GitHub, clique na aba **Actions**.
   - Clique no workflow **Gerar APK Android** (ele já inicia automaticamente após o envio; se quiser rodar manualmente, clique em **Run workflow**).
   - Aguarde cerca de 3 a 5 minutos até ficar verde (`✓`).
   - Clique na execução concluída e role até a seção **Artifacts** no rodapé da página.
   - Clique em **SegurancaFamiliar-APK** para baixar o ZIP, extraia o arquivo `SegurancaFamiliar.apk` e instale nos celulares da família.

---

## Opção 2: Gerar no computador com Android Studio

```bash
npm install --legacy-peer-deps
npm run build
npm install --no-save --legacy-peer-deps @capacitor/core@^7.0.0 @capacitor/cli@^7.0.0 @capacitor/android@^7.0.0
node scripts/prepare-android-apk.mjs
npx cap open android
```

No Android Studio:
1. Aguarde o Gradle sincronizar.
2. Vá em **Build → Build Bundle(s) / APK(s) → Build APK(s)**.

---

## Permissões importantes após instalar o APK no celular

1. Aceite **Localização → "Permitir o tempo todo"**.
2. Aceite **Notificações**.
3. Aceite **Ignorar otimização de bateria** (para o Android não encerrar o rastreamento e o alarme quando a tela estiver bloqueada).
