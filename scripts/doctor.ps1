if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "[缺失] 未检测到 Node.js（需要 >= 22.6，推荐 22.18 LTS 以上）。"
    Write-Host "请先运行：winget install -e --id OpenJS.NodeJS.LTS"
    exit 1
}
& node (Join-Path $PSScriptRoot 'studio.mjs') doctor @args
exit $LASTEXITCODE
