//! Official image wire subset, matching protocols/cursor/aiserver_v1.proto.
#[derive(Clone, PartialEq, ::prost::Message)]
pub struct GetDefaultModelRequest {}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct GetDefaultModelResponse {
    #[prost(string, tag = "1")]
    pub model: String,
    #[prost(string, tag = "2")]
    pub thinking_model: String,
    #[prost(bool, tag = "3")]
    pub max_mode: bool,
    #[prost(string, tag = "4")]
    pub next_default_set_date: String,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct GenerateImageReferenceImage {
    #[prost(string, tag = "1")]
    pub data: String,
    #[prost(string, tag = "2")]
    pub mime_type: String,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct RunGenerateImageRequest {
    #[prost(string, tag = "1")]
    pub description: String,
    #[prost(message, repeated, tag = "2")]
    pub reference_images: Vec<GenerateImageReferenceImage>,
    #[prost(string, tag = "3")]
    pub model_id: String,
    #[prost(bool, tag = "4")]
    pub max_mode: bool,
    #[prost(string, optional, tag = "5")]
    pub aspect_ratio: Option<String>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct RunGenerateImageResponse {
    #[prost(oneof = "run_generate_image_response::Result", tags = "1, 2")]
    pub result: Option<run_generate_image_response::Result>,
}

pub mod run_generate_image_response {
    #[derive(Clone, PartialEq, ::prost::Oneof)]
    pub enum Result {
        #[prost(message, tag = "1")]
        Success(super::RunGenerateImageSuccess),
        #[prost(message, tag = "2")]
        Error(super::RunGenerateImageError),
    }
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct RunGenerateImageSuccess {
    #[prost(string, tag = "1")]
    pub image_data: String,
    #[prost(string, tag = "2")]
    pub mime_type: String,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct RunGenerateImageError {
    #[prost(string, tag = "1")]
    pub error: String,
    #[prost(bool, tag = "2")]
    pub model_restricted: bool,
    #[prost(int32, optional, tag = "3")]
    pub provider_status_code: Option<i32>,
    #[prost(bool, tag = "4")]
    pub content_safety_blocked: bool,
}
