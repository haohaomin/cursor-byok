//! RepositoryService wire subset from protocols/cursor/aiserver_v1.proto.
use prost::{Message, Oneof};

#[derive(Clone, PartialEq, Message)]
pub struct Repository {
    #[prost(string, tag = "1")]
    pub relative_workspace_path: String,
    #[prost(string, tag = "4")]
    pub repo_name: String,
    #[prost(string, tag = "5")]
    pub repo_owner: String,
    #[prost(int32, optional, tag = "8")]
    pub num_files: Option<i32>,
    #[prost(string, tag = "11")]
    pub workspace_uri: String,
}
#[derive(Clone, PartialEq, Message)]
pub struct RepositoryRequest {
    #[prost(message, optional, tag = "1")]
    pub repository: Option<Repository>,
}
#[derive(Clone, PartialEq, Message)]
pub struct HandshakeRequest {
    #[prost(message, optional, tag = "1")]
    pub repository: Option<Repository>,
    #[prost(string, tag = "2")]
    pub root_hash: String,
    #[prost(string, tag = "5")]
    pub path_key_hash: String,
    #[prost(int32, tag = "6")]
    pub path_key_hash_type: i32,
    #[prost(bool, tag = "7")]
    pub do_copy: bool,
    #[prost(message, optional, tag = "9")]
    pub local_codebase_root_info: Option<LocalCodebaseFileInfo>,
}
#[derive(Clone, PartialEq, Message)]
pub struct LocalCodebaseFileInfo {
    #[prost(string, tag = "1")]
    pub encrypted_relative_path: String,
    #[prost(string, tag = "2")]
    pub hash: String,
    #[prost(message, repeated, tag = "3")]
    pub children: Vec<LocalCodebaseFileInfo>,
}
#[derive(Clone, PartialEq, Message)]
pub struct HandshakeResponse {
    #[prost(int32, tag = "1")]
    pub status: i32,
    #[prost(message, repeated, tag = "2")]
    pub codebases: Vec<Codebase>,
}
#[derive(Clone, PartialEq, Message)]
pub struct Codebase {
    #[prost(string, tag = "1")]
    pub codebase_id: String,
    #[prost(int32, tag = "2")]
    pub status: i32,
}
#[derive(Clone, PartialEq, Message)]
pub struct PartialPath {
    #[prost(string, tag = "1")]
    pub path: String,
    #[prost(string, tag = "2")]
    pub hash: String,
}
#[derive(Clone, PartialEq, Message)]
pub struct File {
    #[prost(string, tag = "1")]
    pub path: String,
    #[prost(string, tag = "2")]
    pub contents: String,
}
#[derive(Clone, PartialEq, Message)]
pub struct LocalFile {
    #[prost(message, optional, tag = "1")]
    pub file: Option<File>,
    #[prost(string, tag = "2")]
    pub hash: String,
    #[prost(string, tag = "3")]
    pub source_path: String,
}
#[derive(Clone, PartialEq, Message)]
pub struct UpdateRequest {
    #[prost(string, tag = "2")]
    pub codebase_id: String,
    #[prost(oneof = "UpdatePath", tags = "3, 4")]
    pub path: Option<UpdatePath>,
    #[prost(message, repeated, tag = "5")]
    pub ancestors: Vec<PartialPath>,
    #[prost(int32, tag = "6")]
    pub update_type: i32,
    #[prost(message, repeated, tag = "7")]
    pub updates: Vec<FileUpdate>,
}
#[derive(Clone, PartialEq, Oneof)]
pub enum UpdatePath {
    #[prost(message, tag = "3")]
    Directory(PartialPath),
    #[prost(message, tag = "4")]
    File(LocalFile),
}
#[derive(Clone, PartialEq, Message)]
pub struct FileUpdate {
    #[prost(oneof = "BatchPath", tags = "1, 2")]
    pub path: Option<BatchPath>,
    #[prost(message, repeated, tag = "3")]
    pub ancestors: Vec<PartialPath>,
    #[prost(int32, tag = "4")]
    pub update_type: i32,
}
#[derive(Clone, PartialEq, Oneof)]
pub enum BatchPath {
    #[prost(message, tag = "1")]
    Directory(PartialPath),
    #[prost(message, tag = "2")]
    File(LocalFile),
}
#[derive(Clone, PartialEq, Message)]
pub struct StatusResponse {
    #[prost(int32, tag = "1")]
    pub status: i32,
}
#[derive(Clone, PartialEq, Message)]
pub struct SyncCompleteRequest {
    #[prost(message, repeated, tag = "1")]
    pub codebases: Vec<SyncStatus>,
}
#[derive(Clone, PartialEq, Message)]
pub struct SyncStatus {
    #[prost(string, tag = "1")]
    pub codebase_id: String,
    #[prost(int32, tag = "2")]
    pub status: i32,
    #[prost(int32, tag = "7")]
    pub failed_upload_count: i32,
    #[prost(int32, tag = "8")]
    pub failed_delete_count: i32,
    #[prost(int32, tag = "11")]
    pub failed_subtree_count: i32,
    #[prost(bool, tag = "13")]
    pub hit_iteration_limit: bool,
}
#[derive(Clone, PartialEq, Message)]
pub struct MerkleRequest {
    #[prost(string, tag = "2")]
    pub codebase_id: String,
    #[prost(message, optional, tag = "3")]
    pub path: Option<PartialPath>,
    #[prost(message, repeated, tag = "4")]
    pub paths: Vec<PartialPath>,
}
#[derive(Clone, PartialEq, Message)]
pub struct MerkleMismatch {
    #[prost(message, repeated, tag = "1")]
    pub children: Vec<PartialPath>,
}
#[derive(Clone, PartialEq, Message)]
pub struct MerkleResult {
    #[prost(oneof = "MerkleValue", tags = "1, 2")]
    pub result: Option<MerkleValue>,
}
#[derive(Clone, PartialEq, Oneof)]
pub enum MerkleValue {
    #[prost(bool, tag = "1")]
    Match(bool),
    #[prost(message, tag = "2")]
    Mismatch(MerkleMismatch),
}
#[derive(Clone, PartialEq, Message)]
pub struct MerkleResponse {
    #[prost(oneof = "MerkleValue", tags = "1, 2")]
    pub result: Option<MerkleValue>,
    #[prost(message, repeated, tag = "3")]
    pub results: Vec<MerkleResult>,
}
#[derive(Clone, PartialEq, Message)]
pub struct SearchRequest {
    #[prost(string, tag = "1")]
    pub query: String,
    #[prost(message, optional, tag = "2")]
    pub repository: Option<Repository>,
    #[prost(int32, tag = "3")]
    pub top_k: i32,
    #[prost(string, optional, tag = "7")]
    pub glob_filter: Option<String>,
    #[prost(string, optional, tag = "8")]
    pub not_glob_filter: Option<String>,
}
#[derive(Clone, PartialEq, Message)]
pub struct SemSearchRequest {
    #[prost(message, optional, tag = "1")]
    pub request: Option<SearchRequest>,
}
#[derive(Clone, PartialEq, Message)]
pub struct SearchResponse {
    #[prost(message, repeated, tag = "1")]
    pub code_results: Vec<CodeResult>,
}
#[derive(Clone, PartialEq, Message)]
pub struct SemSearchResponse {
    #[prost(message, optional, tag = "1")]
    pub response: Option<SearchResponse>,
}
#[derive(Clone, PartialEq, Message)]
pub struct CodeResult {
    #[prost(message, optional, tag = "1")]
    pub code_block: Option<CodeBlock>,
    #[prost(float, tag = "2")]
    pub score: f32,
}
#[derive(Clone, PartialEq, Message)]
pub struct CodeBlock {
    #[prost(string, tag = "1")]
    pub path: String,
    #[prost(message, optional, tag = "3")]
    pub range: Option<Range>,
    #[prost(string, tag = "4")]
    pub contents: String,
}
#[derive(Clone, PartialEq, Message)]
pub struct Range {
    #[prost(message, optional, tag = "1")]
    pub start: Option<Position>,
    #[prost(message, optional, tag = "2")]
    pub end: Option<Position>,
}
#[derive(Clone, PartialEq, Message)]
pub struct Position {
    #[prost(int32, tag = "1")]
    pub line: i32,
    #[prost(int32, tag = "2")]
    pub column: i32,
}
#[derive(Clone, PartialEq, Message)]
pub struct UploadLimits {
    #[prost(int32, tag = "1")]
    pub soft_limit: i32,
    #[prost(int32, tag = "2")]
    pub hard_limit: i32,
}
#[derive(Clone, PartialEq, Message)]
pub struct Empty {}
