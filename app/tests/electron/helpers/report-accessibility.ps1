param([Parameter(Mandatory)][int]$ElectronPid)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$handle = (Get-Process -Id $ElectronPid).MainWindowHandle
if ($handle -eq [IntPtr]::Zero) { throw "No window for the test Electron process" }
$root = [Windows.Automation.AutomationElement]::FromHandle($handle)
$buttons = [Windows.Automation.PropertyCondition]::new(
    [Windows.Automation.AutomationElement]::ControlTypeProperty,
    [Windows.Automation.ControlType]::Button)
$results = foreach ($button in $root.FindAll([Windows.Automation.TreeScope]::Descendants, $buttons)) {
    $name = $button.Current.Name
    if ($name -notmatch 'Cost / Sum|^Back to report value$|^Explain calculation|^Design$') { continue }
    $pattern = $null
    $item = [ordered]@{
        name = $name
        focusable = $button.Current.IsKeyboardFocusable
        enabled = $button.Current.IsEnabled
        invokable = $button.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)
    }
    if ($button.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
        $item.disclosure = $pattern.Current.ExpandCollapseState.ToString()
    }
    [pscustomobject]$item
}
ConvertTo-Json -InputObject @($results) -Compress
