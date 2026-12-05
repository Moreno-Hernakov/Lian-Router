use std::{fs, path::PathBuf};
use lianrouter_console::ConsoleTarget;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    platform::run_return::EventLoopExtRunReturn,
    window::WindowBuilder,
};
use windows::{core::{w, HSTRING, Interface}, Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK}};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings4;
use wry::{NewWindowResponse, PermissionResponse, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

type AppResult<T> = Result<T, &'static str>;

pub fn show_error(message: &str) {
    // SAFETY: valid owned UTF-16 strings, no borrowed native window handle.
    unsafe { MessageBoxW(None, &HSTRING::from(message), w!("LianRouter Console"), MB_OK | MB_ICONERROR); }
}

fn config_path() -> AppResult<PathBuf> {
    let root = std::env::var_os("LOCALAPPDATA").ok_or("Windows LOCALAPPDATA is unavailable.")?;
    Ok(PathBuf::from(root).join("LianRouterConsole").join("connection.json"))
}

fn save_target(path: &std::path::Path, target: &ConsoleTarget) -> AppResult<()> {
    let parent = path.parent().ok_or("The configuration directory is unavailable.")?;
    fs::create_dir_all(parent).map_err(|_| "Cannot create the connection settings directory.")?;
    fs::write(path, target.to_config().map_err(|_| "Cannot encode connection settings.")?)
        .map_err(|_| "Cannot save the console address. Check your Windows profile permissions.")
}

fn disable_credential_saving(webview: &WebView) -> AppResult<()> {
    // SAFETY: these COM interfaces belong to this UI thread and live WebView.
    unsafe {
        let native = webview.webview();
        let settings = native.Settings().and_then(|settings| settings.cast::<ICoreWebView2Settings4>())
            .map_err(|_| "Update Microsoft Edge WebView2 Runtime to disable credential saving.")?;
        settings.SetIsPasswordAutosaveEnabled(false).map_err(|_| "Cannot disable password saving.")?;
        settings.SetIsGeneralAutofillEnabled(false).map_err(|_| "Cannot disable form autofill.")?;
    }
    Ok(())
}

fn console_view(window: &tao::window::Window, context: &mut WebContext, target: ConsoleTarget) -> AppResult<WebView> {
    let navigation = target.clone();
    let view = WebViewBuilder::new_with_web_context(context)
        .with_devtools(false)
        .with_general_autofill_enabled(false)
        .with_browser_extensions_enabled(false)
        .with_browser_accelerator_keys(false)
        .with_default_context_menus(false)
        // Override Wry's default arguments, which otherwise disable SmartScreen.
        .with_additional_browser_args("")
        .with_navigation_handler(move |url| navigation.allows_navigation(&url))
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_permission_handler(|_| PermissionResponse::Deny)
        .build(window).map_err(|_| "Cannot create the console WebView. Install or update Microsoft Edge WebView2 Runtime.")?;
    disable_credential_saving(&view)?;
    view.load_url(target.url()).map_err(|_| "Cannot open the console address.")?;
    Ok(view)
}

pub fn run() -> AppResult<()> {
    let path = config_path()?;
    let saved = match fs::read_to_string(&path) {
        Ok(json) => Some(ConsoleTarget::from_config(&json)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err("Cannot read connection settings. Check your Windows profile permissions."),
    };
    let initial_settings = match saved {
        Some(Ok(target)) => format!("document.getElementById('url').value={};", serde_json::to_string(target.url()).map_err(|_| "Cannot display saved settings.")?),
        Some(Err(message)) => format!("window.showError({});", serde_json::to_string(message).map_err(|_| "Cannot display settings error.")?),
        None => String::new(),
    };
    let mut event_loop = EventLoopBuilder::<String>::with_user_event().build();
    let window = WindowBuilder::new().with_title("LianRouter Console — Connect")
        .with_inner_size(LogicalSize::new(1050.0, 780.0))
        .with_min_inner_size(LogicalSize::new(520.0, 540.0))
        .build(&event_loop).map_err(|_| "Cannot create the console window.")?;
    let profile = path.parent().ok_or("Cannot locate the WebView profile.")?.join("WebView2");
    fs::create_dir_all(&profile).map_err(|_| "Cannot create the dedicated WebView profile.")?;
    let mut context = WebContext::new(Some(profile));
    let proxy = event_loop.create_proxy();
    let mut view = Some(WebViewBuilder::new_with_web_context(&mut context)
        .with_html(include_str!("connect.html"))
        .with_devtools(false)
        .with_default_context_menus(false)
        .with_additional_browser_args("")
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_permission_handler(|_| PermissionResponse::Deny)
        .with_initialization_script(format!("window.addEventListener('DOMContentLoaded',()=>{{{initial_settings}}},{{once:true}});"))
        .with_ipc_handler(move |request| {
            if request.uri().to_string() == "about:blank" && request.body().len() <= 2048 {
                let _ = proxy.send_event(request.body().clone());
            }
        })
        .build(&window).map_err(|_| "Cannot open the connection screen. Install Microsoft Edge WebView2 Runtime from https://developer.microsoft.com/microsoft-edge/webview2/consumer/ and try again.")?);
    let mut connected = false;
    let mut failure = None;
    event_loop.run_return(|event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(input) if !connected => {
                match ConsoleTarget::parse(&input).and_then(|target| { save_target(&path, &target)?; Ok(target) }) {
                    Ok(target) => {
                        // Destroy the privileged local setup view; remote content gets no IPC handler.
                        view.take();
                        match console_view(&window, &mut context, target.clone()) {
                            Ok(remote) => {
                                window.set_title(&format!("LianRouter Console — {}", target.url()));
                                view = Some(remote);
                                connected = true;
                            }
                            Err(error) => { failure = Some(error); *control_flow = ControlFlow::Exit; }
                        }
                    }
                    Err(message) => {
                        if let Some(view) = &view {
                            let script = format!("window.showError({});", serde_json::to_string(message).unwrap());
                            if view.evaluate_script(&script).is_err() { failure = Some("Cannot display connection error."); *control_flow = ControlFlow::Exit; }
                        }
                    }
                }
            }
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => *control_flow = ControlFlow::Exit,
            _ => {}
        }
    });
    drop(view);
    drop(context);
    failure.map_or(Ok(()), Err)
}
