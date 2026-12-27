use super::{ClientMessage, Result, Thread};

impl Thread {
    fn request_index(&self, id: &str, kind: &str) -> Result<usize> {
        self.chat
            .permissions
            .iter()
            .position(|p| p.request_id == id && p.fields["type"] == kind)
            .ok_or_else(|| "This request was already resolved.".into())
    }

    pub(in crate::runtime) fn respond_permission(
        &mut self,
        request_id: String,
        option_id: Option<String>,
    ) -> Result<()> {
        let index = self.request_index(&request_id, "permission")?;
        let remembered = if let Some(option) = &option_id {
            let choice = self.chat.permissions[index].fields["options"]
                .as_array()
                .and_then(|choices| choices.iter().find(|choice| choice["id"] == *option))
                .ok_or("Invalid permission option.")?;
            matches!(
                choice["kind"].as_str(),
                Some("allow_always" | "reject_always")
            )
        } else {
            false
        };
        self.resolve_request(
            index,
            ClientMessage::PermissionResponse {
                request_id,
                option_id,
            },
        )?;
        self.chat.remembered_choice |= remembered;
        Ok(())
    }

    pub(in crate::runtime) fn answer_question(
        &mut self,
        request_id: String,
        action: String,
        content: Option<String>,
    ) -> Result<()> {
        let index = self.request_index(&request_id, "question")?;
        if action == "accept"
            && let Some(schema) = self.chat.permissions[index].fields["schema"].as_str()
            && !crate::updates::valid_form(Some(schema), content.as_deref())
        {
            return Err("The answer does not match the question schema.".into());
        }
        self.resolve_request(
            index,
            ClientMessage::Answer {
                request_id,
                action,
                content,
            },
        )
    }

    fn resolve_request(&mut self, index: usize, message: ClientMessage) -> Result<()> {
        self.send(message)?;
        let resolved = self.chat.permissions.remove(index);
        self.profile.answer(&resolved.request_id);
        Ok(())
    }
}
