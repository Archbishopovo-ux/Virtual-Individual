use dioxus::prelude::*;
use serde_json::{Value,json};

pub const CSS:&str=include_str!("styles/adoption.css");
pub fn route_count(request:&Value)->usize{
 if request["schema"]!="vi-adoption-window/1"{return 0}
 request["routes"].as_array().filter(|r|!r.is_empty()&&r.len()<=16).map_or(0,Vec::len)
}
pub fn selection(request:&Value,index:&str,name:&str)->Option<Value>{
 let n=index.parse::<usize>().ok()?;
 if n>=route_count(request)||name.chars().count()>64||name.chars().any(char::is_control){return None}
 Some(json!({"schema":"vi-adoption-choice/1","index":n,"name":name.trim()}))
}
#[component]
pub fn AdoptionView(request:Value,on_finish:EventHandler<Value>,on_cancel:EventHandler<()>,on_drag:EventHandler<()>)->Element{
 let mut index=use_signal(String::new);let mut name=use_signal(String::new);let mut sent=use_signal(||false);
 let routes=request["routes"].as_array().cloned().unwrap_or_default();
 let choice=selection(&request,&index(),&name());
 let ready=!sent()&&choice.is_some();
 rsx!{
  style { "{CSS}" }
  main {class:"vi-adopt win", id:"vi-adoption",
   header { class:"adopt-header", onmousedown: move |_| on_drag.call(()),
    span { "VI" }
    button {aria_label:"关闭",class:"adopt-close",onmousedown:move|e|e.stop_propagation(),onclick:move |_| on_cancel.call(()),"×"}
   }
   section {class:"adopt-body",
    h1 {"一个新的个体"}
    p {"选择它使用的模型。以后可以慢慢认识彼此。"}
    div {class:"adopt-field",
     label {r#for:"adopt-route","模型"}
     select {id:"adopt-route",value:"{index}",disabled:sent(),onchange:move |e|index.set(e.value()),
      option {value:"",disabled:true,selected:index().is_empty(),"请选择"}
      for (n,route) in routes.iter().enumerate(){
       option {value:"{n}",selected:index()==n.to_string(), {format!("{} / {}", route["provider"].as_str().unwrap_or(""),route["model"].as_str().unwrap_or(""))}}
      }
     }
    }
    div {class:"adopt-field",label {r#for:"adopt-name","名字（可选）"}
     input {id:"adopt-name",maxlength:64,value:"{name}",disabled:sent(),placeholder:"VI",oninput:move|e|name.set(e.value())}
    }
    p {class:"adopt-note","领养会在本机建立独立个体。模型连接由你选定的服务提供。"}
   }
   footer {class:"adopt-footer",
    button {class:"adopt-primary",disabled:!ready,onclick:move |_|{if !sent(){if let Some(v)=selection(&request,&index(),&name()){sent.set(true);on_finish.call(v)}}},"领养"}
    button {class:"adopt-secondary",disabled:sent(),onclick:move |_|on_cancel.call(()),"稍后"}
   }
  }
 }
}
