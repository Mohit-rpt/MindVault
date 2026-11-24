<#
.SYNOPSIS
    MindVault - Windows 11 Local Background Worker Launcher

.DESCRIPTION
    Automates the startup sequence for running the MindVault background worker
    locally on Windows 11 while consuming jobs from Redis and
    processing AI workloads through Google Gemini API.

.PARAMETER Mode
    Execution mode: 'dev' (hot reload via tsx watch) or 'start' (compiled production bundle). Default: 'dev'.

.PARAMETER Concurrency
    BullMQ worker concurrency. Recommended: 1 for local machines with <= 8 GB RAM. Default: 1.

.PARAMETER SkipPreflight
    Bypass diagnostic preflight verification if already verified.

.PARAMETER PreflightOnly
    Execute preflight diagnostics and exit without launching the worker or consuming queues.

.PARAMETER WorkspaceId
    Optional workspace GUID for tenant isolation. When set, restricts worker processing
    strictly to the queues of the specified workspace.

.EXAMPLE
    .\scripts\start-local-worker.ps1
    .\scripts\start-local-worker.ps1 -PreflightOnly
    .\scripts\start-local-worker.ps1 -WorkspaceId "374f2a69-0192-451a-868f-ad5bd1afd978" -PreflightOnly
    .\scripts\start-local-worker.ps1 -Mode dev -Concurrency 1
    .\scripts\start-local-worker.ps1 -Mode start
#>

[CmdletBinding()]
param(
    [ValidateSet('dev', 'start', 'prod')]
    [string]$Mode = 'dev',

    [int]$Concurrency = 1,

    [string]$WorkspaceId = '',

    [switch]$SkipPreflight,

    [switch]$PreflightOnly
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# Validate WorkspaceId GUID format if provided
if (-not [string]::IsNullOrWhiteSpace($WorkspaceId)) {
    $parsedGuid = [System.Guid]::Empty
    if (-not [System.Guid]::TryParse($WorkspaceId, [ref]$parsedGuid)) {
        Write-Host "  [ FAIL ] Invalid WorkspaceId: '$WorkspaceId' is not a valid GUID." -ForegroundColor Red
        exit 1
    }
}

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $RepoRoot

Write-Host "========================================================================" -ForegroundColor Cyan
Write-Host "  MindVault - Local Windows Background Worker Launcher" -ForegroundColor Cyan
Write-Host "========================================================================" -ForegroundColor Cyan
Write-Host "  Platform:      Windows 11 ($([System.Environment]::OSVersion.VersionString))" -ForegroundColor Gray
Write-Host "  Architecture:  $([System.Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITECTURE'))" -ForegroundColor Gray
Write-Host "  Node Version:  $(node --version)" -ForegroundColor Gray
Write-Host "  Concurrency:   $Concurrency (optimized for local CPU/RAM)" -ForegroundColor Gray
Write-Host "  Target Queues: document-processing, graph-extraction" -ForegroundColor Gray
if (-not [string]::IsNullOrWhiteSpace($WorkspaceId)) {
    Write-Host "  Isolation:     Restricted to workspace $WorkspaceId" -ForegroundColor Magenta
} else {
    Write-Host "  Isolation:     Unrestricted (All Workspaces)" -ForegroundColor Gray
}
Write-Host "  AI Provider:   Google Gemini AI (Cloud API)" -ForegroundColor Gray
Write-Host "========================================================================" -ForegroundColor Cyan
Write-Host ""

$origAuthWs = $env:AUTHORIZED_WORKSPACE_ID
try {
    if (-not [string]::IsNullOrWhiteSpace($WorkspaceId)) {
        $env:AUTHORIZED_WORKSPACE_ID = "$WorkspaceId"
    }

    # 1. Verify Gemini API credentials configured
    Write-Host "[1/3] Checking Google Gemini AI Credentials..." -ForegroundColor Yellow
    if ([string]::IsNullOrWhiteSpace($env:GEMINI_API_KEY)) {
        # Check if present in .env
        if (Test-Path ".env") {
            $envContent = Get-Content ".env" -Raw
            if ($envContent -match 'GEMINI_API_KEY\s*=\s*[''"]?([^''"\r\n\s]+)[''"]?') {
                $maskedKey = $Matches[1].Substring(0, [Math]::Min(8, $Matches[1].Length)) + "...[REDACTED]"
                Write-Host "  [ PASS ] Gemini API key detected in .env: $maskedKey" -ForegroundColor Green
            } else {
                Write-Host "  [ FAIL ] GEMINI_API_KEY is not configured in environment or .env file." -ForegroundColor Red
                Write-Host "  Action required: Set GEMINI_API_KEY in your .env file or environment before launching." -ForegroundColor Yellow
                exit 1
            }
        } else {
            Write-Host "  [ FAIL ] GEMINI_API_KEY is not configured and .env file was not found." -ForegroundColor Red
            exit 1
        }
    } else {
        $maskedKey = $env:GEMINI_API_KEY.Substring(0, [Math]::Min(8, $env:GEMINI_API_KEY.Length)) + "...[REDACTED]"
        Write-Host "  [ PASS ] Gemini API key detected in environment: $maskedKey" -ForegroundColor Green
    }

    # 2. Check and enforce @mindvault/shared distribution freshness (§BLD-01)
    Write-Host ""
    Write-Host "[2/4] Verifying @mindvault/shared Build Freshness..." -ForegroundColor Yellow
    & pnpm exec tsx scripts/verify-worker-preflight.ts --check-build-freshness-only
    if ($LASTEXITCODE -ne 0) {
        if ($Mode -eq 'dev') {
            Write-Host "  [ NOTICE ] Stale or missing @mindvault/shared distribution detected." -ForegroundColor Cyan
            Write-Host "  Synchronizing and rebuilding @mindvault/shared bundle..." -ForegroundColor Cyan
            & pnpm --filter @mindvault/shared build
            if ($LASTEXITCODE -ne 0) {
                Write-Host ""
                Write-Host "  [ ERROR ] Failed to compile @mindvault/shared (exit code $LASTEXITCODE)." -ForegroundColor Red
                Write-Host "  Worker launch halted to prevent running stale shared runtime." -ForegroundColor Red
                exit $LASTEXITCODE
            }
            # Re-verify freshness post-build
            & pnpm exec tsx scripts/verify-worker-preflight.ts --check-build-freshness-only
            if ($LASTEXITCODE -ne 0) {
                Write-Host ""
                Write-Host "  [ ERROR ] @mindvault/shared freshness verification failed after build." -ForegroundColor Red
                exit 1
            }
            Write-Host "  [ PASS ] @mindvault/shared successfully built and verified fresh." -ForegroundColor Green
        } else {
            Write-Host "  [ NOTICE ] Stale or missing @mindvault/shared distribution detected in '$Mode' mode." -ForegroundColor Cyan
            Write-Host "  Building @mindvault/shared production bundle..." -ForegroundColor Cyan
            & pnpm --filter @mindvault/shared build
            if ($LASTEXITCODE -ne 0) {
                Write-Host ""
                Write-Host "  [ ERROR ] Failed to compile @mindvault/shared (exit code $LASTEXITCODE)." -ForegroundColor Red
                exit $LASTEXITCODE
            }
            & pnpm exec tsx scripts/verify-worker-preflight.ts --check-build-freshness-only
            if ($LASTEXITCODE -ne 0) {
                Write-Host ""
                Write-Host "  [ ERROR ] @mindvault/shared freshness check failed." -ForegroundColor Red
                exit 1
            }
            Write-Host "  [ PASS ] @mindvault/shared successfully built and verified fresh." -ForegroundColor Green
        }
    } else {
        Write-Host "  [ PASS ] @mindvault/shared distribution is fresh and synchronized with source." -ForegroundColor Green
    }

    # Ensure worker bundle is built for production modes
    if ($Mode -ne 'dev') {
        if (-not (Test-Path "apps/worker/dist/index.js")) {
            Write-Host "  Building worker bundle..." -ForegroundColor Cyan
            & pnpm --filter @mindvault/worker build
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  [ ERROR ] Failed to compile @mindvault/worker." -ForegroundColor Red
                exit $LASTEXITCODE
            }
        }
    }

    # 3. Run deterministic preflight checks unless explicitly skipped
    if (-not $SkipPreflight) {
        Write-Host ""
        Write-Host "[3/4] Executing Preflight Diagnostic Suite..." -ForegroundColor Yellow
        & pnpm worker:preflight
        if ($LASTEXITCODE -ne 0) {
            Write-Host ""
            Write-Host "  [ ERROR ] Preflight checks failed with exit code $LASTEXITCODE." -ForegroundColor Red
            Write-Host "  Please resolve the reported errors above before launching the worker." -ForegroundColor Yellow
            exit $LASTEXITCODE
        }
    } else {
        Write-Host ""
        Write-Host "[3/4] Preflight check skipped via -SkipPreflight flag." -ForegroundColor DarkYellow
    }

    # Early exit if PreflightOnly switch is requested
    if ($PreflightOnly) {
        Write-Host ""
        Write-Host "========================================================================" -ForegroundColor Green
        Write-Host "  PREFLIGHT DIAGNOSTICS COMPLETED SUCCESSFULLY (-PreflightOnly specified)" -ForegroundColor Green
        Write-Host "  Worker startup halted. No workers launched, no queues consumed." -ForegroundColor Green
        Write-Host "========================================================================" -ForegroundColor Green
        exit 0
    }

    # 4. Configure runtime environment variables for local Windows worker execution
    $env:WORKER_CONCURRENCY = "$Concurrency"
    $env:LLM_PROVIDER = "gemini"
    $env:EMBEDDING_PROVIDER = "gemini"
    $env:EMBEDDING_MODEL = "gemini-embedding-2"

    Write-Host ""
    Write-Host "[4/4] Launching Background Worker in '$Mode' mode..." -ForegroundColor Yellow
    Write-Host "  (Press Ctrl+C to initiate graceful shutdown)" -ForegroundColor DarkGray
    Write-Host "------------------------------------------------------------------------" -ForegroundColor Gray

    if ($Mode -eq 'dev') {
        & pnpm worker:dev
    } else {
        & pnpm worker:start
    }
} finally {
    if (-not [string]::IsNullOrWhiteSpace($WorkspaceId)) {
        if ($null -ne $origAuthWs) {
            $env:AUTHORIZED_WORKSPACE_ID = $origAuthWs
        } else {
            Remove-Item env:AUTHORIZED_WORKSPACE_ID -ErrorAction SilentlyContinue
        }
    }
    Write-Host ""
    Write-Host "Worker execution terminated." -ForegroundColor Cyan
}
