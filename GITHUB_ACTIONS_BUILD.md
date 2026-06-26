# GitHub Actions Build

1. Create an empty GitHub repository.
2. Upload all files from this archive into the repository root.
3. Make sure GitHub received `.github/workflows/build-windows-installer.yml`.
4. If the Actions tab still shows only templates, create `.github/workflows` manually and upload `build-windows-installer.yml` there.
5. Open GitHub Actions -> Build Windows Installer -> Run workflow.
6. Download the `FRESKO-Parser-Windows-Installer` artifact from the finished run.

The installer file will be `dist-electron/FRESKO-Parser-Setup-1.0.0.exe`.

To make the website download it, upload the installer to `/root/fresko-panel/releases/PARSER-Setup.exe`.

The website route is `/api/download/desktop`.
