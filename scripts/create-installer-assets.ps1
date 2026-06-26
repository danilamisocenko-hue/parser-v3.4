param(
  [string]$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
)

Add-Type -AssemblyName System.Drawing

$assetsDir = Join-Path $ProjectRoot "installer-assets"
New-Item -ItemType Directory -Force -Path $assetsDir | Out-Null

function New-Brush([string]$hex) {
  return [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml($hex))
}

function New-Pen([string]$hex, [float]$width = 1) {
  $pen = [System.Drawing.Pen]::new([System.Drawing.ColorTranslator]::FromHtml($hex), $width)
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  return $pen
}

function New-RoundedPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function Use-Bitmap([int]$width, [int]$height, [bool]$transparent, [scriptblock]$draw) {
  $format = if ($transparent) {
    [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
  } else {
    [System.Drawing.Imaging.PixelFormat]::Format24bppRgb
  }

  $bitmap = [System.Drawing.Bitmap]::new($width, $height, $format)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
  $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  if ($transparent) {
    $graphics.Clear([System.Drawing.Color]::Transparent)
  }

  try {
    & $draw $graphics $bitmap
  } finally {
    $graphics.Dispose()
  }

  return $bitmap
}

function Draw-Mark($graphics, [float]$x, [float]$y, [float]$size) {
  $white = New-Brush "#F7FAF7"
  $accent = New-Brush "#A8DFF8"
  $points = [System.Drawing.PointF[]]@(
    [System.Drawing.PointF]::new($x + $size * 0.44, $y + $size * 0.05),
    [System.Drawing.PointF]::new($x + $size * 0.82, $y + $size * 0.05),
    [System.Drawing.PointF]::new($x + $size * 0.57, $y + $size * 0.43),
    [System.Drawing.PointF]::new($x + $size * 0.82, $y + $size * 0.43),
    [System.Drawing.PointF]::new($x + $size * 0.18, $y + $size * 0.95),
    [System.Drawing.PointF]::new($x + $size * 0.42, $y + $size * 0.55),
    [System.Drawing.PointF]::new($x + $size * 0.18, $y + $size * 0.55)
  )
  $graphics.FillPolygon($white, $points)
  $graphics.FillEllipse($accent, $x + $size * 0.67, $y + $size * 0.72, $size * 0.12, $size * 0.12)
  $white.Dispose()
  $accent.Dispose()
}

function Get-IconPngBytes([int]$size) {
  $bitmap = Use-Bitmap $size $size $true {
    param($g, $bmp)
    $scale = $size / 256.0
    $bg = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
      [System.Drawing.RectangleF]::new(0, 0, $size, $size),
      [System.Drawing.ColorTranslator]::FromHtml("#0B1418"),
      [System.Drawing.ColorTranslator]::FromHtml("#111315"),
      35
    )
    $path = New-RoundedPath (12 * $scale) (12 * $scale) ($size - 24 * $scale) ($size - 24 * $scale) (54 * $scale)
    $g.FillPath($bg, $path)
    $g.DrawPath((New-Pen "#2A4B55" (2.5 * $scale)), $path)
    Draw-Mark $g (54 * $scale) (42 * $scale) (148 * $scale)
    $g.DrawEllipse((New-Pen "#A8DFF8" (3 * $scale)), (74 * $scale), (172 * $scale), (108 * $scale), (18 * $scale))
    $bg.Dispose()
    $path.Dispose()
  }

  $stream = [System.IO.MemoryStream]::new()
  $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
  $bitmap.Dispose()
  return $stream.ToArray()
}

function Write-Ico([string]$path) {
  $sizes = @(16, 24, 32, 48, 64, 128, 256)
  $images = @()
  foreach ($size in $sizes) {
    $images += ,@{
      Size = $size
      Bytes = Get-IconPngBytes $size
    }
  }

  $fs = [System.IO.File]::Create($path)
  $writer = [System.IO.BinaryWriter]::new($fs)
  try {
    $writer.Write([UInt16]0)
    $writer.Write([UInt16]1)
    $writer.Write([UInt16]$images.Count)
    $offset = 6 + (16 * $images.Count)
    foreach ($image in $images) {
      $sizeByte = if ($image.Size -eq 256) { 0 } else { [byte]$image.Size }
      $writer.Write([byte]$sizeByte)
      $writer.Write([byte]$sizeByte)
      $writer.Write([byte]0)
      $writer.Write([byte]0)
      $writer.Write([UInt16]1)
      $writer.Write([UInt16]32)
      $writer.Write([UInt32]$image.Bytes.Length)
      $writer.Write([UInt32]$offset)
      $offset += $image.Bytes.Length
    }
    foreach ($image in $images) {
      $writer.Write([byte[]]$image.Bytes)
    }
  } finally {
    $writer.Dispose()
    $fs.Dispose()
  }
}

function Save-Bmp([string]$path, [int]$width, [int]$height, [scriptblock]$draw) {
  $bitmap = Use-Bitmap $width $height $false $draw
  $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $bitmap.Dispose()
}

$iconPath = Join-Path $assetsDir "icon.ico"
Write-Ico $iconPath
Copy-Item -LiteralPath $iconPath -Destination (Join-Path $assetsDir "installerIcon.ico") -Force
Copy-Item -LiteralPath $iconPath -Destination (Join-Path $assetsDir "uninstallerIcon.ico") -Force
Copy-Item -LiteralPath $iconPath -Destination (Join-Path $assetsDir "installerHeaderIcon.ico") -Force

Save-Bmp (Join-Path $assetsDir "installerHeader.bmp") 150 57 {
  param($g, $bmp)
  $rect = [System.Drawing.Rectangle]::new(0, 0, 150, 57)
  $bg = [System.Drawing.Drawing2D.LinearGradientBrush]::new($rect, [System.Drawing.ColorTranslator]::FromHtml("#F6F7F3"), [System.Drawing.ColorTranslator]::FromHtml("#DFF1F8"), 0)
  $g.FillRectangle($bg, $rect)
  $g.DrawLine((New-Pen "#B8D2DC" 1), 0, 56, 150, 56)
  Draw-Mark $g 10 9 38
  $titleFont = [System.Drawing.Font]::new("Segoe UI", 12, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $subFont = [System.Drawing.Font]::new("Segoe UI", 8, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $g.DrawString("FRESKO", $titleFont, (New-Brush "#101719"), 54, 12)
  $g.DrawString("PARSER SETUP", $subFont, (New-Brush "#52666D"), 55, 30)
  $titleFont.Dispose()
  $subFont.Dispose()
  $bg.Dispose()
}

Save-Bmp (Join-Path $assetsDir "installerSidebar.bmp") 164 314 {
  param($g, $bmp)
  $rect = [System.Drawing.Rectangle]::new(0, 0, 164, 314)
  $bg = [System.Drawing.Drawing2D.LinearGradientBrush]::new($rect, [System.Drawing.ColorTranslator]::FromHtml("#0B1317"), [System.Drawing.ColorTranslator]::FromHtml("#151816"), 65)
  $g.FillRectangle($bg, $rect)

  $gridPen = New-Pen "#203039" 1
  for ($x = -30; $x -lt 200; $x += 26) { $g.DrawLine($gridPen, $x, 0, $x + 92, 314) }
  for ($y = 24; $y -lt 314; $y += 42) { $g.DrawLine($gridPen, 0, $y, 164, $y + 16) }
  $gridPen.Dispose()

  $panel = New-RoundedPath 18 22 128 132 22
  $panelBrush = [System.Drawing.Drawing2D.LinearGradientBrush]::new([System.Drawing.Rectangle]::new(18, 22, 128, 132), [System.Drawing.ColorTranslator]::FromHtml("#10242A"), [System.Drawing.ColorTranslator]::FromHtml("#111513"), 90)
  $g.FillPath($panelBrush, $panel)
  $g.DrawPath((New-Pen "#2D4E58" 1), $panel)
  Draw-Mark $g 48 42 68

  $titleFont = [System.Drawing.Font]::new("Segoe UI", 20, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $subFont = [System.Drawing.Font]::new("Segoe UI", 9, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $monoFont = [System.Drawing.Font]::new("Consolas", 8, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $g.DrawString("FRESKO", $titleFont, (New-Brush "#F7FAF7"), 20, 176)
  $g.DrawString("PARSER", $titleFont, (New-Brush "#F7FAF7"), 20, 201)
  $g.DrawString("DESKTOP WORKSTATION", $subFont, (New-Brush "#A8DFF8"), 21, 234)
  $g.DrawString("LOCAL ENGINE", $monoFont, (New-Brush "#8A9697"), 21, 268)
  $g.DrawString("CLOUD ACCOUNT", $monoFont, (New-Brush "#8A9697"), 21, 282)
  $g.FillEllipse((New-Brush "#6FE0BF"), 122, 270, 7, 7)
  $g.FillEllipse((New-Brush "#A8DFF8"), 122, 284, 7, 7)

  $titleFont.Dispose()
  $subFont.Dispose()
  $monoFont.Dispose()
  $panelBrush.Dispose()
  $panel.Dispose()
  $bg.Dispose()
}

Copy-Item -LiteralPath (Join-Path $assetsDir "installerSidebar.bmp") -Destination (Join-Path $assetsDir "uninstallerSidebar.bmp") -Force
Write-Host "Installer assets generated in $assetsDir"
